import hmac
import ipaddress
import json
import locale
import os
import re
import sys
import time
import pyuac
import psutil
import signal
import socket
import random
import asyncio
import argparse
import requests
import threading
import webbrowser
import subprocess
import pycountry

from flask import Flask, jsonify, render_template, request
from urllib3.exceptions import InsecureRequestWarning, ConnectionError
requests.packages.urllib3.disable_warnings(category=InsecureRequestWarning)
from contextlib import asynccontextmanager

from pymobiledevice3.usbmux import list_devices
from pymobiledevice3.services.mobile_image_mounter import auto_mount
from pymobiledevice3.lockdown import create_using_usbmux, create_using_tcp
from pymobiledevice3.services.amfi import AmfiService
from pymobiledevice3.exceptions import AlreadyMountedError, DeviceHasPasscodeSetError, NoDeviceConnectedError
from pymobiledevice3.services.dvt.instruments.dvt_provider import DvtProvider
from pymobiledevice3.services.dvt.instruments.location_simulation import LocationSimulation
from pymobiledevice3.remote.remote_service_discovery import RemoteServiceDiscoveryService
from pymobiledevice3.remote.userspace_tunnel import TunnelProvider, UserspaceRsdTunnel
from pymobiledevice3.remote.utils import stop_remoted_if_required, resume_remoted_if_required, get_rsds
from pymobiledevice3.remote.tunnel_service import create_core_device_tunnel_service_using_rsd, get_remote_pairing_tunnel_services, start_tunnel, create_core_device_tunnel_service_using_remotepairing, get_core_device_tunnel_services, CoreDeviceTunnelProxy
#from pymobiledevice3.cli.remote import install_driver_if_required
from pymobiledevice3.osu.os_utils import get_os_utils
from pymobiledevice3.bonjour import DEFAULT_BONJOUR_TIMEOUT, browse_mobdev2
from pymobiledevice3.pair_records import get_local_pairing_record, get_remote_pairing_record_filename, get_preferred_pair_record
from pymobiledevice3.common import get_home_folder

from pymobiledevice3.cli.remote import tunnel_task
from pymobiledevice3.lockdown import LockdownClient
from pymobiledevice3.lockdown_service_provider import LockdownServiceProvider
from pymobiledevice3.remote.common import TunnelProtocol


def cli_install_wetest_drivers():
    pass

#========= Arg Parser ========
# Parse command-line arguments
parser = argparse.ArgumentParser()
parser.add_argument('--no-browser', action='store_true', help='Skip auto opening the browser')
parser.add_argument('--port', type=int, help='Specify port number to listen on for web browser requests')
parser.add_argument('--wifihost', type=str, help='Specify the wifi IP address to connect to')
parser.add_argument('--udid', type=str, help='Specify the device udid to target')
parser.add_argument('--api-token', type=str, default=os.environ.get('GEOPORT_API_TOKEN', ''), help='Optional Bearer token required for remote API access')
args = parser.parse_args()
#========= Arg Parser ========

if sys.platform == 'win32':
    asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
OSUTILS = get_os_utils()


import logging


# Get or create a logger instance named "GeoPort"
logging.basicConfig(
    level=logging.DEBUG,
    format="%(asctime)s - %(levelname)s - %(message)s",
    handlers=[logging.StreamHandler()]
)

# Create a logger named "GeoPort"
logger = logging.getLogger("GeoPort")
logging.getLogger("urllib3").setLevel(logging.WARNING)

logging.getLogger('werkzeug').disabled = True
#log.disabled = True

app = Flask(__name__)
API_TOKEN = (args.api_token or "").strip()

PUBLIC_PATHS = {'/', '/health', '/favicon.ico'}


@app.before_request
def _enforce_api_token():
    if not API_TOKEN or request.method == 'OPTIONS' or request.path in PUBLIC_PATHS:
        return None
    auth = request.headers.get('Authorization', '')
    expected = f'Bearer {API_TOKEN}'
    if not hmac.compare_digest(auth, expected):
        return jsonify({'error': 'Unauthorized: valid Bearer token required'}), 401
    return None


@app.route('/health', methods=['GET'])
def health_check():
    return jsonify({
        'ok': True,
        'auth_required': bool(API_TOKEN),
        'remote_ip_supported': True,
    })


@app.route('/connect_remote_ip', methods=['POST'])
def connect_remote_ip():
    global udid, connection_type, rsd_data, rsd_host, rsd_port, _active_tunnel, _active_tunnel_udid, _active_rsd
    data = request.get_json(silent=True) or {}
    host = str(data.get('host', '')).strip()
    target_udid = str(data.get('udid', '')).strip() or None
    try:
        port = int(data.get('port', 49152))
    except (TypeError, ValueError):
        return jsonify({'error': 'Port must be a valid integer'}), 400

    if not host:
        return jsonify({'error': 'Remote iPhone IP or hostname is required'}), 400
    if not (1 <= port <= 65535):
        return jsonify({'error': 'Port must be between 1 and 65535'}), 400

    async def _connect_remote():
        global _active_tunnel, _active_tunnel_udid, _active_rsd, rsd_host, rsd_port, rsd_data, udid, connection_type
        await _close_userspace_tunnel()
        tunnel = UserspaceRsdTunnel(
            serial=target_udid,
            autopair=True,
            remotepairing=True,
            remotepairing_address=(host, port),
        )
        rsd = await tunnel.aopen()
        try:
            await auto_mount(rsd)
        except Exception as mount_err:
            logger.warning(f"auto_mount warning (remote IP): {mount_err}")
        _active_tunnel = tunnel
        _active_tunnel_udid = rsd.udid
        _active_rsd = rsd
        udid = rsd.udid
        connection_type = 'RemoteIP'
        rsd_host = rsd.service.address[0]
        rsd_port = str(rsd.service.address[1])
        rsd_data = [rsd_host, rsd_port]
        rsd_data_map.setdefault(udid, {})['RemoteIP'] = {'host': rsd_host, 'port': rsd_port}
        return {
            'udid': rsd.udid,
            'product_version': getattr(rsd, 'product_version', ''),
            'rsd_data': rsd_data,
        }

    try:
        info = _run_pmd(_connect_remote(), timeout=90)
        return jsonify(info)
    except Exception as e:
        logger.error(f"Remote IP connect failed ({host}:{port}): {e}")
        return jsonify({'error': f'Failed to connect to {host}:{port}: {e}'}), 502

# Define constants
# Get the home directory of the current user
home_dir = os.path.expanduser("~")
is_windows = sys.platform == 'win32'
base_directory = getattr(sys, '_MEIPASS', os.path.abspath(os.path.dirname(sys.argv[0])))
flask_port = 54321
api_url = "https://projectzerothree.info/api.php?format=json"
api_data = None
user_locale = None
location = None
rsd_data = None
rsd_host = None
rsd_port = None
rsd_data_map = {}
wifi_address = None
wifihost = args.wifihost
wifi_port = None
connection_type = None
udid = None
lockdown = None
ios_version = None
pair_record = None
error_message = None
sudo_message = ""
captured_output = None
GITHUB_REPO = 'davesc63/GeoPort'
CURRENT_VERSION_FILE = 'CURRENT_VERSION'
BROADCAST_FILE = 'BROADCAST'
APP_VERSION_NUMBER = "2.3.3"
APP_VERSION_TYPE = "fuel"
terminate_tunnel_thread = False
terminate_location_thread = False
location_threads = []
timeout = DEFAULT_BONJOUR_TIMEOUT

# Get the current platform using sys.platform
current_platform = sys.platform

# Map the platform names to standard values
platform = {
    'win32': 'Windows',
    'linux': 'Linux',
    'darwin': 'MacOS',
}.get(current_platform, 'Unknown')

# Check if running as sudo (root-free UserspaceRsdTunnel is enabled on macOS)
if current_platform == "darwin":
    if os.geteuid() != 0:
        logger.info("Running without sudo using root-free userspace RSD tunnel")
        sudo_message = ""
    else:
        logger.info("Running as Sudo")
        sudo_message = ""


#========= In-process root-free Userspace RSD Tunnel manager ========
_pmd_loop = None
_pmd_thread = None
_pmd_lock = threading.Lock()
_active_tunnel = None
_active_tunnel_udid = None
_active_rsd = None
_active_dvt = None
_active_loc = None
_wifi_bonjour_ips = {}


def _known_udids_file():
    return get_home_folder() / "geoport_known_udids.json"


def _load_known_udids():
    path = _known_udids_file()
    try:
        data = json.loads(path.read_text())
        if isinstance(data, list):
            return [str(x) for x in data if x]
    except Exception:
        pass
    return []


def _remember_known_udid(dev_udid):
    if not dev_udid:
        return
    udids = _load_known_udids()
    if dev_udid in udids:
        return
    udids.append(dev_udid)
    try:
        path = _known_udids_file()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(udids))
    except Exception as e:
        logger.warning(f"Could not save known UDID cache: {e}")


async def _create_wifi_lockdown(host, target_udid):
    home = get_home_folder()
    pr = await get_preferred_pair_record(target_udid, home)
    if pr is None:
        return None
    return await create_using_tcp(
        hostname=host,
        identifier=target_udid,
        pair_record=pr,
        autopair=False,
    )


def _pick_lan_address(service):
    ipv4s = []
    others = []
    for addr in getattr(service, 'addresses', []) or []:
        ip_str = str(getattr(addr, 'ip', ''))
        if not ip_str:
            continue
        try:
            ip_obj = ipaddress.ip_address(ip_str)
            if ip_obj.is_loopback or ip_obj.is_link_local:
                continue
            if isinstance(ip_obj, ipaddress.IPv4Address):
                ipv4s.append(ip_str)
            else:
                others.append(ip_str)
        except ValueError:
            continue
    if ipv4s:
        return ipv4s[0]
    if others:
        return others[0]
    return None


def _ensure_pmd_loop():
    global _pmd_loop, _pmd_thread
    with _pmd_lock:
        if _pmd_loop is None or _pmd_loop.is_closed():
            ready = threading.Event()

            def _runner():
                global _pmd_loop
                loop = asyncio.new_event_loop()
                asyncio.set_event_loop(loop)
                _pmd_loop = loop
                ready.set()
                loop.run_forever()

            _pmd_thread = threading.Thread(target=_runner, name="pmd-loop", daemon=True)
            _pmd_thread.start()
            ready.wait(timeout=5)
    return _pmd_loop


def _run_pmd(coro, timeout=90):
    loop = _ensure_pmd_loop()
    future = asyncio.run_coroutine_threadsafe(coro, loop)
    return future.result(timeout=timeout)


async def _close_location_session():
    global _active_dvt, _active_loc
    if _active_loc is not None:
        try:
            await _active_loc.clear()
        except Exception as e:
            logger.warning(f"Error clearing location: {e}")
        try:
            await _active_loc.__aexit__(None, None, None)
        except Exception as e:
            logger.warning(f"Error closing LocationSimulation: {e}")
        _active_loc = None
    if _active_dvt is not None:
        try:
            await _active_dvt.__aexit__(None, None, None)
        except Exception as e:
            logger.warning(f"Error closing DvtProvider: {e}")
        _active_dvt = None


async def _close_userspace_tunnel():
    global _active_tunnel, _active_tunnel_udid, _active_rsd
    await _close_location_session()
    if _active_tunnel is not None:
        try:
            await _active_tunnel.aclose()
        except Exception as e:
            logger.warning(f"Error closing UserspaceRsdTunnel: {e}")
    _active_tunnel = None
    _active_tunnel_udid = None
    _active_rsd = None


def _is_active_tunnel_alive(target_udid):
    if _active_rsd is None or _active_tunnel is None or _active_tunnel_udid != target_udid:
        return False
    # UserspaceRsdTunnel sets _stack to None after tearing down on disconnect/close
    if getattr(_active_tunnel, '_stack', None) is None:
        return False
    return True


async def _ensure_userspace_rsd(target_udid, force_reconnect=False, preferred_conn=None):
    global _active_tunnel, _active_tunnel_udid, _active_rsd, rsd_host, rsd_port, rsd_data
    if not force_reconnect and _is_active_tunnel_alive(target_udid):
        return _active_rsd
    await _close_userspace_tunnel()

    conn = preferred_conn or connection_type or 'USB'
    wifi_ip = _wifi_bonjour_ips.get(target_udid)

    async def _open_wifi_tunnel(ip):
        async def _factory():
            ld = await _create_wifi_lockdown(ip, target_udid)
            if ld is None:
                raise RuntimeError("No saved pairing record found; connect via USB once to pair.")
            proxy = await CoreDeviceTunnelProxy.create(ld)
            return TunnelProvider(service=proxy, lockdown=ld)
        t = UserspaceRsdTunnel(provider_factory=_factory)
        r = await t.aopen()
        return t, r

    tunnel = None
    rsd = None
    if conn in ('Wifi', 'Network') and wifi_ip:
        logger.info(f"Opening Wi-Fi UserspaceRsdTunnel to {target_udid} via {wifi_ip}")
        tunnel, rsd = await _open_wifi_tunnel(wifi_ip)
    else:
        try:
            tunnel = UserspaceRsdTunnel(serial=target_udid, autopair=True)
            rsd = await tunnel.aopen()
        except Exception as usb_err:
            if wifi_ip:
                logger.warning(f"USB tunnel failed ({usb_err}); falling back to Wi-Fi {wifi_ip}")
                tunnel, rsd = await _open_wifi_tunnel(wifi_ip)
            else:
                raise

    try:
        await auto_mount(rsd)
        logger.info(f"Developer disk image ready for {target_udid}")
    except AlreadyMountedError:
        logger.info(f"Developer disk image already mounted for {target_udid}")
    except Exception as e:
        logger.warning(f"auto_mount warning: {e}")

    _active_tunnel = tunnel
    _active_tunnel_udid = target_udid
    _active_rsd = rsd
    rsd_host = rsd.service.address[0]
    rsd_port = str(rsd.service.address[1])
    rsd_data = [rsd_host, rsd_port]
    rsd_data_map.setdefault(target_udid, {})[conn] = {"host": rsd_host, "port": rsd_port}
    return rsd


async def _set_location_userspace(target_udid, latitude, longitude):
    global _active_dvt, _active_loc
    last_err = None
    for attempt in range(2):
        try:
            rsd = await _ensure_userspace_rsd(target_udid, force_reconnect=(attempt > 0))
            if _active_loc is None:
                dvt = DvtProvider(rsd)
                await dvt.__aenter__()
                loc = LocationSimulation(dvt)
                await loc.__aenter__()
                _active_dvt = dvt
                _active_loc = loc
            await _active_loc.set(float(latitude), float(longitude))
            logger.warning(f"Location Set Successfully: {latitude}, {longitude}")
            return
        except Exception as e:
            last_err = e
            logger.warning(f"set_location attempt {attempt + 1} failed ({e}); resetting tunnel")
            await _close_userspace_tunnel()
            rsd_data_map.pop(target_udid, None)
    raise last_err


async def _stop_location_userspace():
    await _close_location_session()
    logger.warning("Location Cleared Successfully")



def fetch_api_data(api_url):
    global api_data
    try:
        api_data = requests.get(api_url, verify=False).json()
        return api_data
    except requests.exceptions.RequestException as e:
        logger.error(f"Error: {e}")
        logger.error(f"API is unreachable or there was an error during the request")
        logger.error("Sorry - Fuel data is not available")
        return None
    except ConnectionError as e:
        logger.error("Error: Name resolution failed.")
        logger.error("Please check your internet connection or the correctness of the API URL.")
        logger.error("Sorry - Fuel data is not available")
        logger.error(f"Details: {e}")
        return None

def create_geoport_folder():
    # Define the path to the GeoPort folder
    geoport_folder = os.path.join(home_dir, 'GeoPort')

    # Check if the GeoPort folder exists, create it if not
    if not os.path.exists(geoport_folder):
        os.makedirs(geoport_folder)
        logger.info(f"GeoPort Home: {geoport_folder}")
        logger.info("GeoPort folder created successfully")

    # Set permissions for the GeoPort folder
    if current_platform == 'win32':
        # Windows permissions (read/write for everyone)
        os.system(f"icacls {geoport_folder} /grant Everyone:(OI)(CI)F")
        logger.info("Permissions set for GeoPort folder on Windows")
    else:  # Linux and MacOS
        # POSIX permissions (read/write for everyone)
        os.chmod(geoport_folder, 0o777)
        logger.info("Permissions set for GeoPort folder on MacOS")



# Define the function to be executed in the thread
def run_tunnel(service_provider):

    try:
        asyncio.run(start_quic_tunnel(service_provider))

        logger.info("run_tun completed")
        sys.exit(0)

    except Exception as e:
        error_message = str(e)

        # Handle the exception, such as logging it or returning an error response
        with app.app_context():
            return jsonify({'error': error_message})

    #return

# Define a function to start the tunnel thread
def start_tunnel_thread(service_provider):
    global terminate_tunnel_thread  # Declare the global variable
    terminate_tunnel_thread = False  # Set the value of the global variable
    thread = threading.Thread(target=run_tunnel, args=(service_provider,))
    thread.start()
    return

async def start_quic_tunnel(service_provider: RemoteServiceDiscoveryService) -> None:

    logger.warning("Start USB QUIC tunnel")

    global terminate_tunnel_thread
    stop_remoted_if_required()
    #install_driver_if_required()

    # if sys.platform == 'win32':
    #     logger.info("Windows System - Driver Check Required")
    #     if version_check(ios_version):
    #         logger.warning("Installing WeTest Driver - QUIC Tunnel")
    #         cli_install_wetest_drivers()

    service = await create_core_device_tunnel_service_using_rsd(service_provider, autopair=True)

    async with service.start_quic_tunnel() as tunnel_result:
        resume_remoted_if_required()

        logger.info(f"QUIC Address: {tunnel_result.address}")
        logger.info(f"QUIC Port: {tunnel_result.port}")
        global rsd_port
        global rsd_host
        rsd_host = tunnel_result.address

        rsd_port = str(tunnel_result.port)


        while True:
            if terminate_tunnel_thread is True:
                return
            # wait user input while the asyncio tasks execute
            await asyncio.sleep(.5)


# Define the function to be executed in the thread
def run_tcp_tunnel(service_provider):

    try:
        asyncio.run(start_tcp_tunnel(service_provider))

        logger.info("run_tun completed")
        sys.exit(0)

    except Exception as e:
        error_message = str(e)

        # Handle the exception, such as logging it or returning an error response
        with app.app_context():
            return jsonify({'error': error_message})

    #return

# Define a function to start the tunnel thread
def start_tcp_tunnel_thread(service_provider):
    global terminate_tunnel_thread  # Declare the global variable
    terminate_tunnel_thread = False  # Set the value of the global variable
    thread = threading.Thread(target=run_tcp_tunnel, args=(service_provider,))
    thread.start()
    return

async def start_tcp_tunnel(service_provider: CoreDeviceTunnelProxy) -> None:

    logger.warning("Start USB TCP tunnel")

    global terminate_tunnel_thread
    stop_remoted_if_required()
    #install_driver_if_required()

    #service = await create_core_device_tunnel_service_using_rsd(service_provider, autopair=True)

    lockdown = create_using_usbmux(udid, autopair=True)
    #print("Lockdown for Windows: ", lockdown)
    service = CoreDeviceTunnelProxy(lockdown)
    #asyncio.run(tunnel_task(service, secrets=None, protocol=TunnelProtocol.TCP), debug=True)
    async with service.start_tcp_tunnel() as tunnel_result:
        logger.info(f"TCP Address: {tunnel_result.address}")
        logger.info(f"TCP Port: {tunnel_result.port}")
        global rsd_port
        global rsd_host
        rsd_host = tunnel_result.address

        rsd_port = str(tunnel_result.port)

        while True:
            if terminate_tunnel_thread is True:
                return
            # wait user input while the asyncio tasks execute
            await asyncio.sleep(.5)





def is_major_version_17_or_greater(version_string):
    # Check if the major version in the given version string is 17 or greater.
    try:
        major_version = int(version_string.split('.')[0])
        return major_version >= 17
    except (ValueError, IndexError):
        # Handle invalid version string or missing major version
        return False

def is_major_version_less_than_16(version_string):
    # Check if the major version in the given version string is 17 or greater.
    try:
        major_version = int(version_string.split('.')[0])
        return major_version < 16
    except (ValueError, IndexError):
        # Handle invalid version string or missing major version
        logger.error(f"Error: {ValueError}, {IndexError}")
        return False


def version_check(version_string):
    try:
        # Split the version string into major and minor version parts
        version_parts = version_string.split('.')

        # Extract the major and minor version parts
        major_version = int(version_parts[0])
        minor_version = int(version_parts[1]) if len(version_parts) > 1 else 0

        # Check if the version string satisfies the condition
        if major_version == 17 and 0 <= minor_version <= 3:
            if sys.platform == 'win32':
                logger.info("Checking Windows Driver requirement")
                logger.info("Driver is required")
            return True
        else:
            if sys.platform == 'win32':
                logger.info("Driver is not required")
                return False
            logger.info("MacOS - pass")
            return False



    except (ValueError, IndexError) as e:
        logger.error(f"Driver check error: {e}")
        # Handle invalid version string or missing major/minor version
        return False

def get_user_country():
    global user_locale
    try:
        # Attempt to get the user's country using locale and pycountry
        user_locale, _ = locale.getlocale()

        if user_locale is None:
            logger.warning("User locale is None. Defaulting to IP geolocation service.")
            return get_country_from_ip()

        country_code = user_locale.split('_')[-1]
        country = pycountry.countries.get(alpha_2=country_code)
        country_name = country.name if country else None

        # If country_name is None, try IP geolocation service as a fallback
        if country_name is None:
            logger.warning("Failed to retrieve country name using locale. Using IP geolocation service.")
            return get_country_from_ip()
        else:
            return country_name

    except Exception as e:
        logger.error(f"Error getting user country: {e}")
        return None


def get_country_from_ip():
    try:
        response = requests.get("http://ip-api.com/json/")
        if response.status_code == 200:
            data = response.json()
            country_name = data.get("country")
            if country_name:
                return country_name
            else:
                logger.warning("Failed to retrieve country name from IP geolocation service.")
        else:
            logger.error(f"Error: Unable to retrieve data. Status code: {response.status_code}")
            logger.warning("Setting to default country")
            country_name = "Spain"
        return country_name
    except Exception as e:
        logger.error(f"Error getting country from IP geolocation service: {e}")
        country_name = "Spain"
        return country_name
def get_devices_with_retry(max_attempts=10):
    if sys.platform == 'win32':
        logger.info(f"iOS Version: {ios_version}")
        if version_check(ios_version):
            logger.info("Windows Driver Install Required")
            cli_install_wetest_drivers()
    for attempt in range(1, max_attempts + 1):
        try:
            devices = asyncio.run(get_rsds(timeout))
            #dev1 = asyncio.run(get_rsds(timeout))
            #devices = asyncio.run(get_core_device_tunnel_services(timeout))
            #print("devices: ", devices)
            #print("dev1: ", dev1)
            if devices:
                return devices  # Return devices if the list is not empty
            else:
                logger.warning(f"Attempt {attempt}: No devices found")
        except Exception as e:
            logger.warning(f"Attempt {attempt}: Error occurred - {e}")
        time.sleep(1)  # Add a delay between attempts if needed
    raise RuntimeError("No devices found after multiple attempts.\n Ensure you are running GeoPort as sudo / Administrator \n Please see the FAQ: https://github.com/davesc63/GeoPort/blob/main/FAQ.md \n If you still have the error please raise an issue on github: https://github.com/davesc63/GeoPort/issues ")


def get_wifi_with_retry(max_attempts=10):
    global udid, wifi_address, wifi_port

    for attempt in range(1, max_attempts + 1):
        try:
            logger.info("Discovering Wifi Devices - This may take a while...")
            devices = asyncio.run(get_remote_pairing_tunnel_services(timeout))
            #devices = get_remote_pairing_tunnel_services(timeout)



            if devices:
                if udid:
                    for device in devices:
                        if device.remote_identifier == udid:
                            logger.info(f"Device found with udid: {udid}.")
                            wifi_address = device.hostname
                            wifi_port = device.port
                            return device
                else:
                    return devices
            else:
                logger.warning(f"Attempt {attempt}: No devices found")
        except Exception as e:
            logger.warning(f"Attempt {attempt}: Error occurred - {e}")

        # Add a delay between attempts
        time.sleep(1)

    raise RuntimeError("No devices found after multiple attempts. Please see the FAQ.")
@app.route('/stop_tunnel', methods=['POST'])
def stop_tunnel_thread():
    global terminate_tunnel_thread, rsd_data, rsd_host, rsd_port
    logger.info("stop tunnel thread")
    terminate_tunnel_thread = True
    try:
        _run_pmd(_close_userspace_tunnel(), timeout=15)
    except Exception as e:
        logger.warning(f"Error closing tunnel: {e}")
    rsd_data_map.clear()
    rsd_data = None
    rsd_host = None
    rsd_port = None
    return jsonify("Tunnel stopped")

@app.route('/api/data/<fuel_type>')
def get_fuel_type_data(fuel_type):
    selected_fuel_region = request.args.get('region', 'All')

    if api_data is None:
        logger.error("API Data is none, Fuel data is not available")
        return jsonify({}), 500  # Return an empty response with status code 500 (Internal Server Error)

    all_region_data = next(
        (region['prices'] for region in api_data['regions'] if region['region'] == selected_fuel_region), [])

    selected_data = next((entry for entry in all_region_data if entry['type'] == fuel_type), None)

    return jsonify(selected_data)


@app.route('/api/fuel_types')
def get_fuel_types():
    selected_fuel_region = request.args.get('region', 'All')

    if api_data is None:
        logger.error("API Data is none, sorry - Fuel data is not available")
        return jsonify({}), 500  # Return an empty response with status code 500 (Internal Server Error)

    all_region_data = next(
        (region['prices'] for region in api_data['regions'] if region['region'] == selected_fuel_region), [])

    fuel_types = set(entry['type'] for entry in all_region_data)

    return jsonify(list(fuel_types))


@app.route('/update_location', methods=['POST'])
def update_location():
    # Use 'request' to get the JSON data from the client
    data = request.get_json()

    # Convert latitude and longitude to float values
    lat = float(data['lat'])
    lng = float(data['lng'])

    global location
    location = f"{lat} {lng}"
    return 'Location updated successfully'

def check_pair_record(udid):
    global pair_record
    logger.info(f"Connection Type: {connection_type}")
    logger.info("Enable Developer Mode")

    home = get_home_folder()
    logger.info(f"Pair Record Home: {home}")

    filename = get_remote_pairing_record_filename(udid)
    logger.info(f"Pair Record File: {filename}")

    # pair_record = get_local_pairing_record(filename, home)
    pair_record = get_preferred_pair_record(udid, home)
    #logger.info(f"Pair Record: {pair_record}")
    return pair_record

def check_developer_mode(udid, connection_type):
    async def _check():
        wifi_ip = _wifi_bonjour_ips.get(udid)
        if connection_type in ('Wifi', 'Network') and wifi_ip:
            ld = await _create_wifi_lockdown(wifi_ip, udid)
            if ld is None:
                raise RuntimeError("No saved pairing record found; connect via USB once to pair.")
        else:
            try:
                ld = await create_using_usbmux(udid, connection_type=connection_type, autopair=True)
            except Exception:
                if not wifi_ip:
                    raise
                ld = await _create_wifi_lockdown(wifi_ip, udid)
                if ld is None:
                    raise
        try:
            return await ld.get_developer_mode_status()
        finally:
            await ld.close()

    try:
        logger.warning("Check Developer Mode")
        result = _run_pmd(_check(), timeout=30)
        logger.info(f"Developer Mode Check result: {result}")
        if result:
            logger.info("Developer Mode is true")
            return True
        logger.warning("Developer Mode is false")
        return False
    except Exception as e:
        logger.error(f"Error checking Developer Mode: {e}")
        return False


def enable_developer_mode(udid, connection_type):
    async def _enable():
        ld = await create_using_usbmux(udid, connection_type=connection_type, autopair=True)
        try:
            try:
                await AmfiService(ld).enable_developer_mode()
                logger.info("Enable complete")
                return True, None
            except DeviceHasPasscodeSetError:
                try:
                    await AmfiService(ld).reveal_developer_mode_option_in_ui()
                    error_message = (
                        "Your iPhone has a passcode set, so Apple blocks turning on Developer Mode automatically.\n\n"
                        "You do NOT need to remove your passcode! The Developer Mode toggle has been revealed:\n"
                        "1. On your iPhone, open Settings -> Privacy & Security -> Developer Mode.\n"
                        "2. Turn it ON and tap Restart.\n"
                        "3. After restarting, unlock your iPhone, tap Turn On, and enter your passcode.\n"
                        "4. Click Refresh and Connect Device in GeoPort."
                    )
                except Exception as reveal_err:
                    logger.error(f"Failed to reveal Developer Mode option: {reveal_err}")
                    error_message = (
                        "Your iPhone has a passcode set, so Developer Mode cannot be enabled automatically.\n\n"
                        f"Also failed to reveal the toggle automatically: {reveal_err}"
                    )
                logger.error(f"{error_message}")
                return False, error_message
        finally:
            await ld.close()

    logger.info(f"Connection Type: {connection_type}")
    logger.info("Enable Developer Mode")
    return _run_pmd(_enable(), timeout=30)




@app.route('/enable_developer_mode', methods=['POST'])
def enable_developer_mode_route():
    try:
        global udid
        data = request.get_json()

        # Extract the udid from the request
        udid = data.get('udid', None)

        success, error_message = enable_developer_mode(udid, connection_type)

        if success:
            # Return a success response with any additional data needed
            return jsonify({'success': True, 'udid': udid})
        else:
            return jsonify({'error': error_message})

    except Exception as e:
        error_message = str(e)
        return jsonify({'error': error_message})



@app.route('/connect_device', methods=['POST'])
def connect_device():
    global udid, connection_type, ios_version, rsd_data, rsd_host, rsd_port, wifi_address

    data = request.get_json()
    logger.info(f"Connect Device Data: {data}")

    # Extract the udid from the request
    udid = data.get('udid', None)
    #ios_version = data.get('ios_version')

    connection_type = data.get('connType')



    if _is_active_tunnel_alive(udid):
        cached = rsd_data_map.get(udid, {}).get(connection_type)
        if cached and cached.get('host') and cached.get('port'):
            logger.info(f"Connect_Device Map - Reusing live RSD for {udid} ({connection_type}): {cached}")
            rsd_data = [cached['host'], cached['port']]
            rsd_host = cached['host']
            rsd_port = cached['port']
            return jsonify({'rsd_data': rsd_data})
    else:
        rsd_data_map.pop(udid, None)


    # Check if developer mode is enabled, and enable it if not
    #logger.info("Must be iOS17")
    if not check_developer_mode(udid, connection_type):
        # Display modal to inform the user and give options
        return jsonify({'developer_mode_required': 'True'})

    if connection_type == "USB":
        return connect_usb(data)

    elif connection_type in ("Network", "Wifi"):
        try:
            rsd = _run_pmd(_ensure_userspace_rsd(udid, preferred_conn=connection_type), timeout=90)
            rsd_host, rsd_port = rsd.service.address[0], str(rsd.service.address[1])
            rsd_data = [rsd_host, rsd_port]
            rsd_data_map.setdefault(udid, {})[connection_type] = {"host": rsd_host, "port": rsd_port}
            return jsonify({'rsd_data': rsd_data})
        except Exception as e:
            logger.error(f"Wi-Fi connect error: {e}")
            return jsonify({'error': str(e)})

    elif connection_type == "Manual":
        check_pair_record(udid)

        if pair_record is None:
            logger.error("No Pair Record Found. Please use a USB Cable to create one")
            return jsonify({"Error": "No Pair Record Found"})
        result = connect_wifi(data)
        # result = await connect_wifi(data)
        # return await connect_wifi(data)
        return result
    else:
        logger.error("Error: No matching connection type")
        return jsonify({"Error": "No matching connection type"})

def check_rsd_data():
    max_attempts = 30
    attempts = 0
    while attempts < max_attempts:
        if rsd_host is not None and rsd_port is not None:
            return True  # Data is available
        time.sleep(1)
        attempts += 1
    return False  # Data is still None after all attempts

def connect_usb(data):
    try:
        global udid, connection_type
        global ios_version
        global rsd_data, rsd_host, rsd_port

        logger.info(f"USB data: {data}")
        udid = data.get('udid', None)
        ios_version = data.get('ios_version')
        connection_type = data.get('connType')
        rsd_host = None
        rsd_port = None

        if ios_version is not None and is_major_version_17_or_greater(ios_version):
            logger.info(f"iOS {ios_version} detected — starting root-free UserspaceRsdTunnel")
            rsd = _run_pmd(_ensure_userspace_rsd(udid), timeout=90)
            rsd_host = rsd.service.address[0]
            rsd_port = str(rsd.service.address[1])
            rsd_data = [rsd_host, rsd_port]
            rsd_data_map.setdefault(udid, {})[connection_type] = {"host": rsd_host, "port": rsd_port}
            logger.info(f"Userspace RSD connected: {rsd_data}")
            return jsonify({'rsd_data': rsd_data})

        elif ios_version is not None and not is_major_version_17_or_greater(ios_version):
            rsd_data = ios_version, udid
            logger.info(f"RSD Data: {rsd_data}")

            # # Check if developer mode is enabled, and enable it if not
            # if not check_developer_mode(udid, connection_type):
            #     # Display modal to inform the user and give options
            #     return jsonify({'developer_mode_required': 'True'})

            # create LockdownServiceProvider
            #global lockdown
            lockdown = create_using_usbmux(udid, autopair=True)
            logger.info(f"Lockdown client = {lockdown}")
            #rsd_data = rsd_host, rsd_port
            rsd_host, rsd_port = rsd_data

            #rsd_data_map[udid] = rsd_data
            rsd_data_map.setdefault(udid, {})[connection_type] = {"host": rsd_host, "port": rsd_port}

            return jsonify({'message': 'iOS version less than 17', 'rsd_data': rsd_data})

        else:
            # Invalid ios_version
            return jsonify({'error': 'No iOS version present'})
    finally:
        logger.warning("Connect Device function completed")

def connect_wifi(data):
    try:
        global udid, wifi_address, connection_type, wifi_port
        global ios_version
        global rsd_data, rsd_host, rsd_port

        logger.info(f"Wifi data: {data}")

        # Extract the udid from the request
        udid = data.get('udid', None)
        ios_version = data.get('ios_version')
        #ios_version = "17.3.1"
        #wifi_address = data.get('wifiAddress')
        #logger.error(f"wifi address: {wifi_address}")
        connection_type = data.get('connType')

        if ios_version is not None and is_major_version_17_or_greater(ios_version):
            logger.info("iOS 17+ detected")

            if version_check(ios_version):
                try:
                    devices = get_wifi_with_retry()
                    #devices = "blah"
                    logger.info(f"Connect Wifi Devices: {devices}")
                    logger.info(f"Wifi Address:  {wifi_address}")
                except RuntimeError as e:
                    error_message = str(e)
                    logger.error(f"Error: {error_message}")
                    return jsonify({'error': 'No Devices Found'})


            rsd_host = None
            rsd_port = None

            # Run tun(devices) as a background task
            #asyncio.create_task(tun(devices))
            #await tun(devices)
            #start_wifi_tunnel_thread(devices)
            start_wifi_tunnel_thread()

            if not check_rsd_data():
                logger.error("RSD Data is None, Perhaps the tunnel isn't established")
            else:
                rsd_data = rsd_host, rsd_port
                logger.info(f"RSD Data: {rsd_data}")

            rsd_data_map.setdefault(udid, {})[connection_type] = {"host": rsd_host, "port": rsd_port}
            logger.info(f"Device Connection Map: {rsd_data_map}")
            return jsonify({'rsd_data': rsd_data})

        elif ios_version is not None and not is_major_version_17_or_greater(ios_version):
            rsd_data = ios_version, udid
            logger.info(f"RSD Data: {rsd_data}")

            # create LockdownServiceProvider
            global lockdown
            lockdown = create_using_usbmux(udid, connection_type=connection_type, autopair=True)
            #lockdown = create_using_tcp(wifi_address, udid)
            logger.info(f"Lockdown client = {lockdown}")

            rsd_data_map.setdefault(udid, {})[connection_type] = {"host": rsd_host, "port": rsd_port}

            return jsonify({'message': 'iOS version less than 17', 'rsd_data': rsd_data})

        else:
            # Invalid ios_version
            return jsonify({'error': 'No iOS version present'})
    finally:
        logger.warning("Connect Device function completed")




async def start_wifi_tcp_tunnel() -> None:

    logger.warning(f"Start Wifi TCP Tunnel")

    global terminate_tunnel_thread
    stop_remoted_if_required()
    #install_driver_if_required()

    # if sys.platform == 'win32':
    #     if is_driver_required:
    #         logger.warning("Installing WeTest Driver")
    #         cli_install_wetest_drivers()

    #service = await create_core_device_tunnel_service_using_remotepairing(udid, wifi_address, wifi_port)
    lockdown = create_using_usbmux(udid)
    service = CoreDeviceTunnelProxy(lockdown)

    async with service.start_tcp_tunnel() as tunnel_result:
        resume_remoted_if_required()

        logger.info(f'Identifier: {service.remote_identifier}')
        logger.info(f'Interface: {tunnel_result.interface}')
        logger.info(f'RSD Address: {tunnel_result.address}')
        logger.info(f'RSD Port: {tunnel_result.port}')
        global rsd_port
        global rsd_host
        rsd_host = tunnel_result.address

        rsd_port = str(tunnel_result.port)


        while True:
            if terminate_tunnel_thread is True:
                return
            # wait user input while the asyncio tasks execute
            await asyncio.sleep(.5)

async def start_wifi_quic_tunnel() -> None:

    logger.warning(f"Start Wifi QUIC Tunnel")

    global terminate_tunnel_thread
    stop_remoted_if_required()
    #install_driver_if_required()

    # if sys.platform == 'win32':
    #     if is_driver_required:
    #         logger.warning("Installing WeTest Driver")
    #         cli_install_wetest_drivers()
    #get_wifi_with_retry()
    service = await create_core_device_tunnel_service_using_remotepairing(udid, wifi_address, wifi_port)
    # lockdown = create_using_usbmux(udid)
    # service = CoreDeviceTunnelProxy(lockdown)

    async with service.start_quic_tunnel() as tunnel_result:
        resume_remoted_if_required()

        logger.info(f'Identifier: {service.remote_identifier}')
        logger.info(f'Interface: {tunnel_result.interface}')
        logger.info(f'RSD Address: {tunnel_result.address}')
        logger.info(f'RSD Port: {tunnel_result.port}')
        global rsd_port
        global rsd_host
        rsd_host = tunnel_result.address

        rsd_port = str(tunnel_result.port)


        while True:
            if terminate_tunnel_thread is True:
                return
            # wait user input while the asyncio tasks execute
            await asyncio.sleep(.5)

# Define a function to start the tunnel thread
def start_wifi_tunnel_thread():
    global terminate_tunnel_thread
    terminate_tunnel_thread = False  # Set the value of the global variable
    thread = threading.Thread(target=run_wifi_tunnel)
    thread.start()
    return

# Entry point for running the tunnel async function
def run_wifi_tunnel():
    try:
        if version_check(ios_version):
            asyncio.run(start_wifi_quic_tunnel())
        #TODO: or win32 / 17.0-17.3 special tunnel

        else:
            asyncio.run(start_wifi_tcp_tunnel())
        #await tun(devices)
    except Exception as e:
        logger.error(f"Error in run_wifi_tunnel: {e}")


@app.route('/mount_developer_image', methods=['POST'])
def mount_developer_image():
    try:
        async def _mount():
            rsd = await _ensure_userspace_rsd(udid)
            await auto_mount(rsd)

        _run_pmd(_mount(), timeout=90)
        return 'Developer image mounted successfully'
    except Exception as e:
        error_message = str(e)
        return jsonify({'error': error_message})

async def set_location_thread(latitude, longitude):
    global terminate_location_thread

    try:
        global rsd_host, rsd_port, udid, ios_version, connection_type

        if udid in rsd_data_map:
            if connection_type in rsd_data_map[udid]:
                rsd_data = rsd_data_map[udid][connection_type]
                rsd_host = rsd_data['host']
                rsd_port = rsd_data['port']

                logger.info(f"RSD in udid mapping is: {rsd_data}")
                logger.info("RSD already created. Reusing connection")
                logger.info(f"RSD Data: {rsd_data}")


                if ios_version is not None and is_major_version_17_or_greater(ios_version):
                    async with RemoteServiceDiscoveryService((rsd_host, rsd_port)) as sp_rsd:
                        with DvtSecureSocketProxyService(sp_rsd) as dvt:
                            LocationSimulation(dvt).set(latitude, longitude)
                            logger.warning("Location Set Successfully")
                            #OSUTILS.wait_return()
                            while not terminate_location_thread:
                                time.sleep(0.5)


                elif ios_version is not None and not is_major_version_17_or_greater(ios_version):
                    with DvtSecureSocketProxyService(lockdown=lockdown) as dvt:
                        LocationSimulation(dvt).clear()
                        LocationSimulation(dvt).set(latitude, longitude)
                        logger.warning("Location Set Successfully")
                        #await asyncio.wait_for(OSUTILS.wait_return(), timeout=1)  # Adjust timeout as needed
                        while not terminate_location_thread:
                            time.sleep(0.5)

                await asyncio.sleep(1)  # Adjust sleep time according to your requirements

    except asyncio.CancelledError:
        # Handle cancellation gracefully
        pass
    except ConnectionResetError as cre:
        if "[Errno 54] Connection reset by peer" in str(cre):
            logger.error("The Set Location buffer is full. Try to 'Stop Location' to clear old connections")
    except Exception as e:
        logger.error(f"Error setting location: {e}")


# Function to start the set_location_thread in a separate thread
def start_set_location_thread(latitude, longitude):
    global terminate_location_thread
    # Stop existing threads
    stop_set_location_thread()

    # Reset the terminate flag before starting the thread
    terminate_location_thread = False



    # Define a helper function to run the async function in the thread
    async def run_async_function():
        await set_location_thread(latitude, longitude)

    # Define a function to periodically check if the thread should terminate
    def check_termination():
        while not terminate_location_thread:
            asyncio.run(asyncio.sleep(1))  # Adjust sleep time as needed
        logger.info("Location Thread Terminated")

    # Create a new thread and start it
    location_thread = threading.Thread(target=lambda: asyncio.run(run_async_function()))
    location_thread.start()

    # Create a new thread for checking termination
    termination_thread = threading.Thread(target=check_termination)
    termination_thread.start()


# Function to stop the location thread
def stop_set_location_thread():
    # Set the flag to indicate that the thread should stop
    global terminate_location_thread
    terminate_location_thread = True




@app.route('/set_location', methods=['POST'])
def set_location():
    try:
        global location, udid, ios_version
        if not udid:
            return jsonify({'error': 'No device connected'})
        if not location:
            return jsonify({'error': 'No location selected'})

        latitude, longitude = location.replace(',', ' ').split()[:2]
        _run_pmd(_set_location_userspace(udid, latitude, longitude), timeout=60)
        return 'Location set successfully'
    except Exception as e:
        error_message = str(e)
        logger.error(f"Error setting location: {error_message}")
        return jsonify({'error': error_message}), 500


@app.route('/stop_location', methods=['POST'])
def stop_location():
    try:
        _run_pmd(_stop_location_userspace(), timeout=30)
        return 'Location cleared successfully'
    except Exception as e:
        error_message = str(e)
        logger.error(f"Error stopping location: {error_message}")
        return jsonify({'error': error_message}), 500


def get_github_version():
    try:
        # Make a request to the GitHub API to get the content of CURRENT_VERSION file
        url = f'https://raw.githubusercontent.com/{GITHUB_REPO}/main/{CURRENT_VERSION_FILE}'
        response = requests.get(url, timeout=5)

        response.raise_for_status()

        # Parse only the version line (ignore trailing key=value metadata lines)
        lines = [line.strip() for line in response.text.splitlines() if line.strip()]
        if not lines:
            return None
        return lines[0].lstrip('vV')
    except requests.RequestException:
        return None


def get_github_broadcast():
    try:
        # Make a request to the GitHub API to get the content of BROADCAST file
        url = f'https://raw.githubusercontent.com/{GITHUB_REPO}/main/{BROADCAST_FILE}'
        response = requests.get(url, timeout=5)
        response.raise_for_status()

        github_broadcast = response.text.strip()
        if not github_broadcast:
            return None
        # Legacy template escapes broadcast text in an alert div; skip raw HTML/script payloads
        if re.search(r'<\s*(script|html|body|div|style)\b', github_broadcast, re.IGNORECASE):
            logger.info("Skipping HTML/script GitHub broadcast payload")
            return None

        return github_broadcast
    except requests.RequestException:
        return None


def _parse_version_tuple(version_str):
    try:
        return tuple(int(part) for part in str(version_str).strip().lstrip('vV').split('.'))
    except (ValueError, AttributeError):
        return None


def remove_ansi_escape_codes(text):
    ansi_escape = re.compile(r'\x1b[^m]*m')
    return ansi_escape.sub('', text)

async def get_network_devices():
# you can also query network lockdown instances using the following:
    async for ip, lockdown in get_mobdev2_lockdowns():
        print(ip, lockdown.short_info)

@app.route('/list_devices')
def py_list_devices():
    async def _list():
        connected_devices = {}
        all_devices = await list_devices()
        logger.info(f"\n\nRaw Devices:  {all_devices}\n")
        country = get_user_country()

        for device in all_devices:
            dev_udid = device.serial
            dev_conn_type = device.connection_type
            _remember_known_udid(dev_udid)
            ld = await create_using_usbmux(dev_udid, connection_type=dev_conn_type, autopair=True)
            try:
                info = dict(ld.short_info)
                wifi_connection_state = await ld.get_enable_wifi_connections()
                if not wifi_connection_state:
                    logger.info("Enabling Wifi Connections")
                    await ld.set_enable_wifi_connections(True)
                    wifi_connection_state = True
                info['wifiState'] = wifi_connection_state
                info['userLocale'] = country
            finally:
                await ld.close()

            label = "Wifi" if dev_conn_type == "Network" else dev_conn_type
            connected_devices.setdefault(dev_udid, {}).setdefault(label, []).append(info)

        # Fallback: Bonjour mobdev2 discovery for paired iPhones on the same Wi-Fi that usbmuxd omits
        known_udids = _load_known_udids()
        if known_udids:
            try:
                services = await browse_mobdev2(timeout=3)
                for svc in services:
                    ip = _pick_lan_address(svc)
                    if not ip:
                        continue
                    for known_udid in known_udids:
                        if "Wifi" in connected_devices.get(known_udid, {}):
                            continue
                        try:
                            ld = await _create_wifi_lockdown(ip, known_udid)
                            if ld is None or not ld.paired:
                                if ld is not None:
                                    await ld.close()
                                continue
                            try:
                                info = dict(ld.short_info)
                                info['ConnectionType'] = 'Network'
                                info['wifiState'] = True
                                info['userLocale'] = country
                                _wifi_bonjour_ips[known_udid] = ip
                                connected_devices.setdefault(known_udid, {}).setdefault("Wifi", []).append(info)
                                logger.info(f"Discovered paired iPhone over Bonjour Wi-Fi: {known_udid} at {ip}")
                                break
                            finally:
                                await ld.close()
                        except Exception as bonjour_err:
                            logger.debug(f"Bonjour TCP check failed for {ip} ({known_udid}): {bonjour_err}")
            except Exception as e:
                logger.warning(f"Bonjour mobdev2 scan warning: {e}")

        return connected_devices

    try:
        connected_devices = _run_pmd(_list(), timeout=30)
        logger.info(f"\n\nConnected Devices: {connected_devices}\n")
        return jsonify(connected_devices)
    except Exception as e:
        error_message = str(e)
        logger.error(f"Error listing devices: {error_message}")
        return jsonify({'error': error_message})

def clear_geoport():
    logger.info("clear any GeoPort instances")
    substring = "GeoPort"

    for process in psutil.process_iter(['pid', 'name']):
        if substring in process.info['name']:
            logger.info(f"Found process: {process.info['pid']} - {process.info['name']}")

            # Terminate the process
            process.terminate()
    else:
        logger.warning("No GeoPort found")


def clear_old_geoport():
    logger.info("clear old GeoPort instances")
    substring = "GeoPort"

    current_pid = os.getpid()

    for process in psutil.process_iter(['pid', 'name']):
        if substring in process.info['name'] and process.info['pid'] != current_pid:
            logger.info(f"Found process: {process.info['pid']} - {process.info['name']}")

            # Terminate the process
            process.terminate()


def shutdown_server():
    logger.warning("shutdown server")
    try:
        _run_pmd(_close_userspace_tunnel(), timeout=15)
    except Exception as e:
        logger.warning(f"Error during shutdown tunnel cleanup: {e}")
    clear_geoport()
    os._exit(0)


def terminate_threads():
    """
    Terminate all threads.
    """
    for thread in threading.enumerate():
        if thread != threading.main_thread():
            logger.info(f"thread: {thread}")
            terminate_flag = threading.Event()
            terminate_flag.set()
            #thread.terminate()  # Terminate the thread

def list_threads():
    """
    Terminate all threads.
    """
    for thread in threading.enumerate():
        logger.info(f"thread: {thread}")
def cancel_async_tasks():
    try:
        #loop = asyncio.get_running_loop()
        tasks = asyncio.all_tasks()
        for task in tasks:
            logger.info(f"task: {task}")
            task.cancel()
    except RuntimeError as e:
        if "no running event loop" in str(e):
            logger.error("No running event loop found.")
        else:
            raise e  # Re-raise the error if it's not related to the event loop



@app.route('/exit', methods=['POST'])
def exit_app():
    logger.warning("Exit GeoPort")
    shutdown_server()
    # Send a response to the client immediately
    response = {"success": True, "message": "Server is shutting down..."}

    return jsonify(response)


@app.route('/')
def index():
    # global error_message
    fetch_api_data(api_url)
    # Get the GitHub version
    github_version = get_github_version()
    github_broadcast = get_github_broadcast()
    user_locale = get_user_country()
    logger.info(f"Country: {user_locale}")
    logger.info(f"Current platform: {platform}")
    logger.info(f"App Version = {APP_VERSION_NUMBER}")
    logger.info(f"base dir =  {base_directory}")
    logger.info(f"GitHub Version = {github_version}")

    #list_devices()
    # Compare parsed semantic version tuples with the locally hardcoded version
    remote_ver = _parse_version_tuple(github_version) if github_version else None
    local_ver = _parse_version_tuple(APP_VERSION_NUMBER)
    if remote_ver and local_ver and remote_ver > local_ver:
        version_message = f"Update available. New Version is {github_version}"
    elif remote_ver and local_ver and remote_ver < local_ver:
        version_message = f"Beta Testing. App version is {APP_VERSION_NUMBER} - github is {github_version}"
    else:
        version_message = None

    return render_template('map.html', version_message=version_message, github_broadcast=github_broadcast,
                           user_locale=user_locale, app_version_num=APP_VERSION_NUMBER,
                           app_version_type=APP_VERSION_TYPE, error_message=error_message, current_platform=platform,
                           sudo_message=sudo_message)


def open_browser():
    time.sleep(2)  # Wait for the Flask app to start
    #webbrowser.open(f'http://localhost:{chosen_port}')
    browser = webbrowser.get()
    browser.open(f'http://localhost:{chosen_port}')


def is_port_in_use(port):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        return s.connect_ex(('localhost', port)) == 0
    # with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
    #     try:
    #         s.bind((' ', port))
    #         return False  # Port is available
    #     except OSError:
    #         return True  # Port is already in use


# Define try_bind_listener_on_free_port function
def try_bind_listener_on_free_port():
    global chosen_port
    min_port = 49215
    max_port = 65535

    # Check if --port argument is provided
    if args.port:
        chosen_port = args.port
    else:
        chosen_port = flask_port

    if is_port_in_use(chosen_port):
        chosen_port = random.randint(min_port, max_port)
    logger.info(f'Serving: http://localhost:{chosen_port}')
    return chosen_port


if __name__ == '__main__':
    #create_geoport_folder()
    if is_windows:
        try:
            import pyi_splash

            pyi_splash.update_text('UI Loaded ...')
            logger.info("clear splash")
            pyi_splash.close()
        except:
            pass
        if not pyuac.isUserAdmin():
            print("Relaunching as Admin")
            pyuac.runAsAdmin()
    #else:




    chosen_port = try_bind_listener_on_free_port()

    # Check if --no-browser flag is provided
    if not args.no_browser:
        open_browser()
    else:
        logger.info("--no-browser flag passed")
        logger.info("Running without auto-browser popup")



    #threading.Thread(target=open_browser).start()

    app.run(debug=True, use_reloader=False, port=chosen_port, host='0.0.0.0')




