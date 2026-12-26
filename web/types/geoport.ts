export interface SavedLocation {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  notes: string;
  created_at: string;
}

export interface DeviceInfo {
  Identifier: string;
  DeviceClass: string;
  DeviceName: string;
  BuildVersion: string;
  ProductVersion: string;
  ProductType: string;
  UniqueDeviceID: string;
  ConnectionType: string;
  wifiState?: boolean;
  userLocale?: string;
}

export interface DeviceEntry {
  key: string;
  udid: string;
  connectionType: string;
  label: string;
  info: DeviceInfo;
}
