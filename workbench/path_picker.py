"""Platform-specific file dialogs and a standalone entry point for Tk."""

import json
import sys


def native_dialog(kind, options):
    if sys.platform == "win32":
        from workbench.windows_file_dialog import open_windows_dialog

        return open_windows_dialog(kind, **options)

    from tkinter import Tk, filedialog

    root = Tk()
    root.withdraw()
    try:
        root.attributes("-topmost", True)
        if kind == "directory":
            return filedialog.askdirectory(parent=root, title="Choose a folder", mustexist=True, **options) or None
        types = [("KT YAML configuration", ("*.yaml", "*.yml"))]
        if kind == "save":
            return filedialog.asksaveasfilename(
                parent=root, title="Save Creature configuration", filetypes=types,
                defaultextension=".yaml", confirmoverwrite=False, **options,
            ) or None
        return filedialog.askopenfilename(parent=root, title="Choose a KT configuration", filetypes=types, **options) or None
    finally:
        root.destroy()


if __name__ == "__main__":
    print(json.dumps(native_dialog(**json.load(sys.stdin))))
