"""Launch the signed game and exercise its touch controls through Android."""
import atexit
import io
from PIL import Image, ImageOps
import pathlib
import re
import subprocess
import time
import xml.etree.ElementTree as ET

def adb(*args):
    return subprocess.check_output(['adb', *args])

def find(text, timeout=75, resource_id=None):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if b'dumped to:' not in adb('shell', 'uiautomator', 'dump', '/sdcard/island-view.xml'):
            time.sleep(.5)
            continue
        try:
            tree = ET.fromstring(adb('exec-out', 'cat', '/sdcard/island-view.xml'))
        except ET.ParseError:
            time.sleep(1)
            continue
        for node in tree.iter('node'):
            label = node.get('text', '') + ' ' + node.get('content-desc', '')
            matches_id = resource_id is None or node.get('resource-id') == resource_id
            if matches_id and text in label and node.get('enabled') != 'false':
                x1, y1, x2, y2 = map(int, re.findall(r'\d+', node.get('bounds')))
                return str((x1+x2)//2), str((y1+y2)//2)
        time.sleep(.5)
    raise AssertionError(f'Android did not expose control {text!r}')

def tap(text, resource_id=None):
    adb('shell', 'input', 'tap', *find(text, resource_id=resource_id))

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
# Read moving instruments from actual frames. UIAutomator can miss its idle
# window while the distance changes, but its initial layout gives exact bounds.
tree = ET.fromstring(adb('exec-out','cat','/sdcard/island-view.xml'))
def bounds(field):
    node = next(n for n in tree.iter('node') if n.get('resource-id') == field)
    return tuple(map(int,re.findall(r'\d+',node.get('bounds'))))
range_box, power_box = bounds('flightRange'), bounds('flightSpeed')
start_label = next(n.get('text') for n in tree.iter('node') if n.get('resource-id')=='flightRange')
initial_distance = int(re.search(r'\d+', start_label)[0])
def digits(frame,box):
    gray=ImageOps.grayscale(frame.crop(box)).resize(((box[2]-box[0])*4,(box[3]-box[1])*4))
    ink=gray.point(lambda n: 0 if n>145 else 255)
    ink=ImageOps.expand(ink,border=12,fill=255)
    ink.save('instrument.png')
    txt=subprocess.check_output(['tesseract','instrument.png','stdout','--psm','7','-c',
        'tessedit_char_whitelist=0123456789%'],stderr=subprocess.DEVNULL).decode()
    match=re.search(r'\d+',txt)
    return int(match[0]) if match else None
swipe(.23,.82,.23,.51)
deadline=time.monotonic()+25
while time.monotonic()<deadline:
    frame=Image.open(io.BytesIO(adb('exec-out','screencap','-p')))
    power=digits(frame,power_box)
    distance=digits(frame,range_box)
    print('Visible HUD',power,distance,flush=True)
    if power==100 and distance is not None and 0<distance<initial_distance-5: break
    time.sleep(.5)
else: raise AssertionError('Throttle or travel did not register on the visible HUD')
swipe(.76,.72,.85,.62)
screenshot('flight')
adb('shell','input','tap', str(w-70), '45')
tap('Парк дронов')
tap('БЭК')
tap('Начать упражнение')
find('До буёв')
swipe(.24,.8,.24,.52)
time.sleep(2)
screenshot('water')
adb('shell','input','tap',str(w-70),'45')
find('Начать упражнение')
adb('shell', 'am', 'force-stop', 'game.island.flight')
adb('shell', 'am', 'start', '-W', '-n', 'game.island.flight/.FlightActivity')
tap('В кампанию')
find('Позывной «Север»', resource_id='storyTitle')
tap('Городской совет и снабжение')
find('Риф принимает сводки', resource_id='civilianReport')
tap('Городской совет и снабжение')
tap('После шторма')
find('Найти ретранслятор и буй')
screenshot('recovery-brief')
tap('Начать разведку')
find('Приблизить камеру')
screenshot('recovery-scout')
adb('shell', 'input', 'tap', str(w-70), '45')
tap('Задание')
tap('Островной район', 'classicMode')
tap('Обстановка и условия финала')
find('Мосты', resource_id='supportDetail')
screenshot('classic-brief')
