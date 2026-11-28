"""Launch the signed game and exercise its touch controls through Android."""
import pathlib
import re
import subprocess
import time
import xml.etree.ElementTree as ET

def adb(*args):
    return subprocess.check_output(['adb', *args])

def tap(text, timeout=60):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        adb('shell', 'uiautomator', 'dump', '/sdcard/island-view.xml')
        tree = ET.fromstring(adb('exec-out', 'cat', '/sdcard/island-view.xml'))
        for node in tree.iter('node'):
            label = node.get('text', '') + ' ' + node.get('content-desc', '')
            if text in label:
                x1, y1, x2, y2 = map(int, re.findall(r'\d+', node.get('bounds')))
                adb('shell', 'input', 'tap', str((x1+x2)//2), str((y1+y2)//2))
                return
        time.sleep(.5)
    raise AssertionError(f'Android did not expose control {text!r}')

def screenshot(name):
    pathlib.Path(name + '.png').write_bytes(adb('exec-out', 'screencap', '-p'))

adb('install', '-r', 'IslandFlight.apk')
adb('shell', 'am', 'start', '-W', '-n', 'game.island.flight/.FlightActivity')
time.sleep(5)
screenshot('school')
tap('Начать упражнение')
time.sleep(2)
# The activity requests landscape. Use actual display bounds for the floating pad.
header = adb('exec-out', 'screencap', '-p')
w = int.from_bytes(header[16:20], 'big')
h = int.from_bytes(header[20:24], 'big')
assert w > h
def swipe(x1, y1, x2, y2):
    adb('shell', 'input', 'swipe', str(int(w*x1)), str(int(h*y1)),
        str(int(w*x2)), str(int(h*y2)), '450')
swipe(.23, .82, .23, .51)
swipe(.76, .72, .85, .62)
time.sleep(1)
screenshot('flight')
adb('shell', 'uiautomator', 'dump', '/sdcard/island-flight.xml')
panel = ET.fromstring(adb('exec-out', 'cat', '/sdcard/island-flight.xml'))
labels = ' '.join(n.get('text','') + ' ' + n.get('content-desc','') for n in panel.iter('node'))
assert 'Мощность' in labels and re.search(r'\b[1-9]\d*%', labels), labels
tap('Прервать')
tap('Парк дронов')
tap('БЭК')
tap('Начать упражнение')
screenshot('water')
tap('Прервать')
adb('shell', 'am', 'force-stop', 'game.island.flight')
adb('shell', 'am', 'start', '-W', '-n', 'game.island.flight/.FlightActivity')
tap('Начать упражнение')
