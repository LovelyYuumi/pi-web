// The MCP SDK's default POSIX environment omits the graphical session. Pass only
// the extra discovery/session values, never unrelated credentials or MCP overrides.
const sessionKeys = /^(DISPLAY|XAUTHORITY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|XDG_SESSION_TYPE|XDG_CURRENT_DESKTOP|XDG_CONFIG_HOME|XDG_DATA_HOME|XDG_DATA_DIRS|DBUS_SESSION_BUS_ADDRESS|AT_SPI_BUS_ADDRESS|CHROME_CONFIG_HOME|PROGRAMFILES\(X86\)|PROGRAMW6432)$/i;
export function displaySessionEnv(source = process.env) {
  return Object.fromEntries(Object.entries(source).filter(([key, value]) =>
    sessionKeys.test(key) && typeof value === "string" && value !== ""));
}
