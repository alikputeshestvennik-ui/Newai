"""Launch the signed game and exercise its touch controls through Android."""
import atexit
import pathlib
import re
import subprocess
import time
import xml.etree.ElementTree as ET

def adb(*args):
    return subprocess.check_output(['adb', *args])

def find(text, timeout=75):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        adb('shell', 'uiautomator', 'dump', '/sdcard/island-view.xml')
        try:
            tree = ET.fromstring(adb('exec-out', 'cat', '/sdcard/island-view.xml'))
        except ET.ParseError:
            time.sleep(1)
            continue
        for node in tree.iter('node'):
            label = node.get('text', '') + ' ' + node.get('content-desc', '')
            if text in label and node.get('enabled') != 'false':
                x1, y1, x2, y2 = map(int, re.findall(r'\d+', node.get('bounds')))
                return str((x1+x2)//2), str((y1+y2)//2)
        time.sleep(.5)
    raise AssertionError(f'Android did not expose control {text!r}')

def tap(text):
    adb('shell', 'input', 'tap', *find(text))

def screenshot(name):
    pathlib.Path(name + '.png').write_bytes(adb('exec-out', 'screencap', '-p'))

def diagnostics():
    screenshot('last')
    view=adb('exec-out','cat','/sdcard/island-view.xml')
    pathlib.Path('last-view.xml').write_bytes(view)
    pathlib.Path('android.log').write_bytes(adb('logcat', '-d', '-s', 'chromium', 'IslandFlight', 'AndroidRuntime', 'ActivityTaskManager'))
atexit.register(diagnostics)
adb('shell','settings','put','secure','immersive_mode_confirmations','confirmed')
adb('shell','wm','size','720x1280')
adb('shell','wm','density','240')
adb('install', '-r', 'IslandFlight.apk')
adb('shell', 'am', 'start', '-W', '-n', 'game.island.flight/.FlightActivity')
start = find('Начать упражнение')
screenshot('school')
adb('shell','input','tap',*start)
find('Мощность 0%')
# The activity requests landscape. Use actual display bounds for the floating pad.
header = adb('exec-out', 'screencap', '-p')
w = int.from_bytes(header[16:20], 'big')
h = int.from_bytes(header[20:24], 'big')
assert w > h
def swipe(x1, y1, x2, y2):
    adb('shell', 'input', 'swipe', str(int(w*x1)), str(int(h*y1)),
        str(int(w*x2)), str(int(h*y2)), '450')
def telemetry():
    adb('shell', 'uiautomator', 'dump', '/sdcard/island-data.xml')
    xml=adb('exec-out','cat','/sdcard/island-data.xml')
    pathlib.Path('readout.xml').write_bytes(xml)
    return xml.decode('utf-8')

def distance_from_hud(xml):
    match = re.search(r'Дистанция (\d+) м', xml)
    assert match, xml
    return int(match[1])

initial_distance = distance_from_hud(telemetry())
swipe(.23, .82, .23, .51)
find('Мощность 100%', timeout=35)
swipe(.76, .72, .85, .62)
time.sleep(1)
assert distance_from_hud(telemetry()) < initial_distance
screenshot('flight')
adb('shell','input','tap', str(w-70), '45')
tap('Парк дронов')
tap('БЭК')
tap('Начать упражнение')
find('До буёв')
swipe(.24,.8,.24,.52)
find('Мощность 100%')
screenshot('water')
adb('shell','input','tap',str(w-70),'45')
find('Начать упражнение')
adb('shell', 'am', 'force-stop', 'game.island.flight')
adb('shell', 'am', 'start', '-W', '-n', 'game.island.flight/.FlightActivity')
tap('Начать упражнение')
