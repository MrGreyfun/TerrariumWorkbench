"""Windows Explorer file, folder and save dialogs with per-monitor DPI scaling."""

from contextlib import contextmanager
from ctypes import POINTER, Structure, WINFUNCTYPE, WinDLL, WinError, byref, c_int, c_long, c_void_p, wstring_at
from ctypes.wintypes import DWORD, HANDLE, HWND, HINSTANCE, LPCWSTR, RECT, UINT, ULONG
from uuid import UUID


class FilterSpec(Structure):
    _fields_ = [("name", LPCWSTR), ("pattern", LPCWSTR)]


CLSID_FILE_OPEN_DIALOG = UUID("dc1c5a9c-e88a-4dde-a5a1-60f82a20aef7").bytes_le
CLSID_FILE_SAVE_DIALOG = UUID("c0b4e2f3-ba21-4773-8dba-335ec946eb8b").bytes_le
IID_FILE_DIALOG = UUID("42f85136-db7e-439c-85f1-e4075d135fc8").bytes_le
IID_SHELL_ITEM = UUID("43826d1e-e718-42ee-bc55-a1e261c37bfe").bytes_le

COINIT_APARTMENTTHREADED = 0x2
CLSCTX_INPROC_SERVER = 0x1
DPI_PER_MONITOR_V2 = -4
ERROR_CANCELLED_HRESULT = 0x800704C7
FOS_OVERWRITEPROMPT = 0x2
FOS_NOCHANGEDIR = 0x8
FOS_PICKFOLDERS = 0x20
FOS_FORCEFILESYSTEM = 0x40
FOS_NOTESTFILECREATE = 0x10000
SIGDN_FILESYSPATH = 0x80058000
WS_EX_TOOLWINDOW = 0x80
WS_EX_TOPMOST = 0x8
WS_POPUP = 0x80000000

ole32 = WinDLL("ole32")
ole32.CoInitializeEx.argtypes = [c_void_p, DWORD]
ole32.CoInitializeEx.restype = c_long
ole32.CoUninitialize.argtypes = []
ole32.CoUninitialize.restype = None
ole32.CoCreateInstance.argtypes = [c_void_p, c_void_p, DWORD, c_void_p, POINTER(c_void_p)]
ole32.CoCreateInstance.restype = c_long
ole32.CoTaskMemFree.argtypes = [c_void_p]
ole32.CoTaskMemFree.restype = None

shell32 = WinDLL("shell32")
shell32.SHCreateItemFromParsingName.argtypes = [LPCWSTR, c_void_p, c_void_p, POINTER(c_void_p)]
shell32.SHCreateItemFromParsingName.restype = c_long

user32 = WinDLL("user32", use_last_error=True)
user32.GetForegroundWindow.argtypes = []
user32.GetForegroundWindow.restype = HWND
user32.GetWindowRect.argtypes = [HWND, POINTER(RECT)]
user32.CreateWindowExW.argtypes = [
    DWORD, LPCWSTR, LPCWSTR, DWORD, c_int, c_int, c_int, c_int, HWND, HANDLE, HINSTANCE, c_void_p,
]
user32.CreateWindowExW.restype = HWND
user32.DestroyWindow.argtypes = [HWND]
set_thread_dpi = getattr(user32, "SetThreadDpiAwarenessContext", None)
if set_thread_dpi:
    set_thread_dpi.argtypes = [HANDLE]
    set_thread_dpi.restype = HANDLE


def com_method(index, name, *argtypes, result=c_long):
    return WINFUNCTYPE(result, *argtypes)(index, name)


# Slots follow the Windows SDK definitions of IUnknown, IModalWindow, IFileDialog and IShellItem.
release = com_method(2, "Release", result=ULONG)
show = com_method(3, "Show", HWND)
set_file_types = com_method(4, "SetFileTypes", UINT, POINTER(FilterSpec))
set_options = com_method(9, "SetOptions", DWORD)
get_options = com_method(10, "GetOptions", POINTER(DWORD))
set_folder = com_method(12, "SetFolder", c_void_p)
set_file_name = com_method(15, "SetFileName", LPCWSTR)
set_title = com_method(17, "SetTitle", LPCWSTR)
get_result = com_method(20, "GetResult", POINTER(c_void_p))
set_default_extension = com_method(22, "SetDefaultExtension", LPCWSTR)
get_display_name = com_method(5, "GetDisplayName", DWORD, POINTER(c_void_p))


def check_hresult(status):
    if status < 0:
        raise WinError(status & 0xFFFFFFFF)


@contextmanager
def com_pointer():
    pointer = c_void_p()
    try:
        yield pointer
    finally:
        if pointer:
            release(pointer)


@contextmanager
def dialog_owner():
    area = RECT()
    user32.GetWindowRect(user32.GetForegroundWindow(), byref(area))
    # Keep the dialog visible on the active monitor without disabling a browser window.
    owner = user32.CreateWindowExW(
        WS_EX_TOOLWINDOW | WS_EX_TOPMOST, "Static", None, WS_POPUP,
        (area.left + area.right) // 2, (area.top + area.bottom) // 2,
        1, 1, None, None, None, None,
    )
    if not owner:
        raise WinError()
    try:
        yield owner
    finally:
        user32.DestroyWindow(owner)


def configure_dialog(dialog, kind, initialdir, initialfile):
    options = DWORD()
    check_hresult(get_options(dialog, byref(options)))
    flags = options.value | FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR
    if kind == "directory":
        flags |= FOS_PICKFOLDERS
    elif kind == "save":
        flags = (flags & ~FOS_OVERWRITEPROMPT) | FOS_NOTESTFILECREATE
    check_hresult(set_options(dialog, flags))
    if kind != "directory":
        filters = FilterSpec("KT YAML configuration", "*.yaml;*.yml")
        check_hresult(set_file_types(dialog, 1, byref(filters)))
    if kind == "save":
        check_hresult(set_default_extension(dialog, "yaml"))
    if initialfile:
        check_hresult(set_file_name(dialog, initialfile))
    with com_pointer() as folder:
        check_hresult(shell32.SHCreateItemFromParsingName(initialdir, None, IID_SHELL_ITEM, byref(folder)))
        check_hresult(set_folder(dialog, folder))


@contextmanager
def picker_apartment():
    old_dpi = set_thread_dpi(DPI_PER_MONITOR_V2) if set_thread_dpi else None
    try:
        check_hresult(ole32.CoInitializeEx(None, COINIT_APARTMENTTHREADED))
        try:
            yield
        finally:
            ole32.CoUninitialize()
    finally:
        if old_dpi:
            set_thread_dpi(old_dpi)


def open_windows_dialog(kind, initialdir, initialfile=""):
    with picker_apartment(), dialog_owner() as owner, com_pointer() as dialog:
        clsid = CLSID_FILE_SAVE_DIALOG if kind == "save" else CLSID_FILE_OPEN_DIALOG
        check_hresult(ole32.CoCreateInstance(clsid, None, CLSCTX_INPROC_SERVER, IID_FILE_DIALOG, byref(dialog)))
        configure_dialog(dialog, kind, initialdir, initialfile)
        titles = {
            "file": "Choose a KT configuration",
            "directory": "Choose a folder",
            "save": "Save Creature configuration",
        }
        check_hresult(set_title(dialog, titles[kind]))
        status = show(dialog, owner)
        if (status & 0xFFFFFFFF) == ERROR_CANCELLED_HRESULT:
            return None
        check_hresult(status)
        with com_pointer() as item:
            check_hresult(get_result(dialog, byref(item)))
            path = c_void_p()
            try:
                check_hresult(get_display_name(item, SIGDN_FILESYSPATH, byref(path)))
                return wstring_at(path)
            finally:
                ole32.CoTaskMemFree(path)
