import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from "electron";

interface MenuActions {
  onSettings: () => void;
  /** Missing in an app that cannot build itself again. */
  onRebuild?: () => void;
}

export const rebuildItem = "rebuild";

/**
 * Electron's own menu also has a File menu, whose only entry on macOS is Close Window with ⌘W. Octave has one window
 * and no tabs, so that key would mostly be pressed by habit.
 */
export function macMenu({ onSettings, onRebuild }: MenuActions) {
  const separator: MenuItemConstructorOptions = { type: "separator" };
  return Menu.buildFromTemplate([
    {
      label: app.name,
      submenu: [
        { role: "about" },
        separator,
        { label: "Settings…", accelerator: "Command+,", click: onSettings },
        // A single & would only mark the next letter.
        ...(onRebuild ? [{ id: rebuildItem, label: "Rebuild && Restart", accelerator: "Shift+Command+R", click: onRebuild }] : []),
        separator,
        { role: "services" },
        separator,
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        separator,
        { role: "quit" },
      ],
    },
    { role: "editMenu" },
    onRebuild ? viewMenu() : { role: "viewMenu" },
    { role: "windowMenu" },
  ]);
}

/** The usual one, except that ⇧⌘R does not belong to Force Reload. Two entries with one key would leave it to chance which one runs. */
function viewMenu(): MenuItemConstructorOptions {
  return {
    label: "View",
    submenu: [
      { role: "reload" },
      { label: "Force Reload", click: () => BrowserWindow.getFocusedWindow()?.webContents.reloadIgnoringCache() },
      { role: "toggleDevTools" },
      { type: "separator" },
      { role: "resetZoom" },
      { role: "zoomIn" },
      { role: "zoomOut" },
      { type: "separator" },
      { role: "togglefullscreen" },
    ],
  };
}
