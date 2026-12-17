#!/usr/bin/env python3
"""选机位：把 firmware/cam_stream 从 USB 直出的摄像头画面显示在浏览器里。

用法：python3 scripts/cam_preview.py [--port /dev/cu.usbmodemXXXX] [--http 8088]
依赖：pyserial（pip install pyserial，PlatformIO 自带的 python 也有）
只在本机 127.0.0.1 提供页面。保存的机位照片放在 ~/vibe-cam-shots，不进仓库。
"""
import argparse
import glob
import json
import re
import struct
import sys
import threading
import time
import zlib
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import serial

MAGIC = b"VIBEFRM1"
HEADER = struct.Struct("<8sIIHHBBH")
MAX_JPEG = 2_000_000
SHOTS = Path.home() / "vibe-cam-shots"
COMMANDS = {"size svga", "size xga", "size uxga", "light 0", "light 1", "reinit", "q 4", "q 6", "q 10", "q 16"}
TUNING = re.compile(r"set [a-z0-9_]{2,12} -?\d{1,4}|reg [0-9a-f]{1,3} [0-9a-f]{1,2} [0-9a-f]{1,2}")


def parse(buf):
    """从 buf 里取出完整的帧，返回 (帧列表, 坏帧数)；buf 原地截短。"""
    frames, bad = [], 0
    while True:
        i = buf.find(MAGIC)
        if i < 0:
            del buf[:max(0, len(buf) - len(MAGIC) + 1)]
            return frames, bad
        del buf[:i]
        if len(buf) < HEADER.size:
            return frames, bad
        _, n, crc, w, h, q, light, _ = HEADER.unpack_from(buf)
        if n > MAX_JPEG:
            del buf[:len(MAGIC)]
            bad += 1
            continue
        if len(buf) < HEADER.size + n:
            return frames, bad
        jpg = bytes(buf[HEADER.size:HEADER.size + n])
        if zlib.crc32(jpg) == crc:
            frames.append({"jpg": jpg, "w": w, "h": h, "q": q, "light": light})
            del buf[:HEADER.size + n]
        else:   # 丢了字节：从下一个帧头重新对齐
            del buf[:len(MAGIC)]
            bad += 1


class Camera:
    def __init__(self, port):
        self.port = port
        self.cond = threading.Condition()
        self.frame, self.seq, self.bad, self.status = None, 0, 0, "正在连接板子"
        self.times, self.outbox = [], []
        threading.Thread(target=self.run, daemon=True).start()

    def run(self):
        while True:
            port = self.port or next(iter(sorted(glob.glob("/dev/cu.usbmodem*") + glob.glob("/dev/ttyACM*"))), None)
            if not port:
                self.status = "没找到板子的原生 USB 口，检查数据线"
                time.sleep(1)
                continue
            try:
                self.read(port)
            except (serial.SerialException, OSError) as e:
                self.status = f"USB 断开，正在重连（{e}）"
                time.sleep(1)

    def read(self, port):
        with serial.Serial(port, 115200, timeout=0.05, write_timeout=1) as s:
            self.status = "已连上，等第一帧画面"
            buf, last_ping, last_frame = bytearray(), 0, time.time()
            while True:
                if time.time() - last_ping > 2:
                    s.write(b"ping\n")
                    last_ping = time.time()
                while self.outbox:
                    s.write(self.outbox.pop(0).encode() + b"\n")
                buf += s.read(max(1, s.in_waiting))
                frames, bad = parse(buf)
                self.bad += bad
                if frames:
                    last_frame = time.time()
                    with self.cond:
                        self.times = [t for t in self.times if last_frame - t < 3] + [last_frame] * len(frames)
                        self.frame, self.status = frames[-1], "ok"
                        self.seq += 1
                        self.cond.notify_all()
                elif time.time() - last_frame > 5:
                    self.status = "USB 连着但没有画面：板子上可能不是 cam_stream 固件，或者摄像头排线松了"

    def wait(self, after):
        with self.cond:
            self.cond.wait_for(lambda: self.seq > after, timeout=3)
            return self.frame, self.seq


PAGE = r"""<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>选机位</title>
<style>
body{margin:0;background:#15181a;color:#e8ecee;font:15px/1.5 -apple-system,"PingFang SC",sans-serif}
main{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:16px;padding:16px}
.view{position:relative;background:#000;align-self:start}
.view canvas{display:block;width:100%;cursor:crosshair}
#ghost{position:absolute;inset:0;width:100%;height:100%;opacity:.45;pointer-events:none;display:none}
#over{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
#zoom{width:100%;image-rendering:pixelated;background:#000;display:block}
button{font:inherit;color:inherit;background:#2a3034;border:1px solid #465056;border-radius:6px;padding:6px 11px;cursor:pointer}
button.on{background:#2f6b45;border-color:#4d9c69}
.row{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}
#sharp{font-size:40px;font-weight:600;line-height:1.1;font-variant-numeric:tabular-nums}
.bar{height:10px;background:#2a3034;border-radius:5px;overflow:hidden}.bar i{display:block;height:100%;width:0;background:#4d9c69}
small,#msg{color:#a3aeb4}#msg.bad{color:#ffb27a}
#shots{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:12px;padding:0 16px 24px}
#shots img{width:100%;display:block}
</style>
<main><section>
<div class="view"><canvas id="live" width="800" height="600"></canvas><img id="ghost" alt=""><svg id="over" viewBox="0 0 100 100" preserveAspectRatio="none"></svg></div>
<div class="row">
<button data-c="size svga">800×600</button><button data-c="size xga">1024×768</button><button data-c="size uxga">1600×1200（和正式照片一样）</button>
<button data-c="reinit">去横条纹</button><button id="light">补光灯</button><button id="grid" class="on">构图线</button></div>
<small>切换分辨率或去条纹时，画面会停几秒。</small>
<div id="msg">正在连接</div></section>
<aside>
<div>清晰度</div><div id="sharp">–</div><div class="bar"><i id="fill"></i></div>
<small>绿条满格 = 这次见过的最清楚。只比较同一个画面、同一分辨率。</small>
<div class="row"><button id="reset">重新记最高值</button></div>
<div>局部放大 <small>点画面选位置</small></div><canvas id="zoom" width="320" height="240"></canvas>
<div class="row"><button id="save">保存这个机位（空格键）</button></div>
</aside></main>
<div id="shots"></div>
<script>
const $=i=>document.getElementById(i),live=$('live'),g=live.getContext('2d',{willReadFrequently:true}),z=$('zoom').getContext('2d');
let seq=0,best=0,cur=0,avg=0,px=.5,py=.5,light=0,n=0,last=null,key='';
const send=c=>fetch('/cmd',{method:'POST',body:c});
function grid(){$('over').innerHTML=$('grid').classList.contains('on')?
 '<g stroke="#fff" stroke-opacity=".45" stroke-width="1" fill="none"><path vector-effect="non-scaling-stroke" d="M33.3 0V100M66.6 0V100M0 33.3H100M0 66.6H100"/><rect vector-effect="non-scaling-stroke" stroke="#ffd166" stroke-opacity=".9" x="6" y="6" width="88" height="88"/></g>':''}
function sharp(){ // 拉普拉斯方差，按平均亮度归一化，减小开关灯的影响
 const w=live.width,h=live.height,s=Math.round(Math.min(w,h)*.5),x0=Math.round(Math.max(0,Math.min(w-s,px*w-s/2))),y0=Math.round(Math.max(0,Math.min(h-s,py*h-s/2)));
 const d=g.getImageData(x0,y0,s,s).data,l=new Float32Array(s*s);let m=0;
 for(let i=0;i<l.length;i++){l[i]=.3*d[4*i]+.59*d[4*i+1]+.11*d[4*i+2];m+=l[i]}m/=l.length;
 let a=0,b=0,c=0;for(let y=2;y<s-2;y+=2)for(let x=2;x<s-2;x+=2){const i=y*s+x,v=4*l[i]-l[i-2]-l[i+2]-l[i-2*s]-l[i+2*s];a+=v;b+=v*v;c++}
 return 1000*(b/c-(a/c)**2)/Math.max(100,m*m)}
function reset(){best=0;avg=0}
async function loop(){for(;;){try{
 const r=await fetch('/frame?after='+seq);
 if(r.status!==200){$('msg').className='bad';$('msg').textContent=await r.text();await new Promise(f=>setTimeout(f,500));continue}
 seq=+r.headers.get('X-Seq');light=+r.headers.get('X-Light');last=await r.blob();
 const b=await createImageBitmap(last);
 if(live.width!==b.width){live.width=b.width;live.height=b.height;reset()}
 g.drawImage(b,0,0);cur=sharp();avg=avg?avg*.7+cur*.3:cur;best=Math.max(best,avg);
 $('sharp').textContent=avg.toFixed(1);$('fill').style.width=100*avg/best+'%';
 const zw=160,zh=120;z.imageSmoothingEnabled=false;
 z.drawImage(live,Math.max(0,Math.min(b.width-zw,px*b.width-zw/2)),Math.max(0,Math.min(b.height-zh,py*b.height-zh/2)),zw,zh,0,0,320,240);
 $('light').className=light?'on':'';$('light').textContent='补光灯：'+(light?'开':'关');
 $('msg').className='';$('msg').textContent=`${b.width}×${b.height}，${r.headers.get('X-Fps')} 帧/秒，每帧 ${(last.size/1024).toFixed(0)} KB，丢弃坏帧 ${r.headers.get('X-Bad')}`;
 }catch(e){$('msg').className='bad';$('msg').textContent='预览脚本没在运行';await new Promise(f=>setTimeout(f,1000))}}}
async function save(){if(!last)return;const b=last,s=avg,r=await fetch('/save',{method:'POST',body:b});if(!r.ok)return;
 const name=(await r.json()).name,u=URL.createObjectURL(b),d=document.createElement('div');n++;
 d.innerHTML=`<img src="${u}"><div>机位 ${n}，清晰度 ${s.toFixed(1)}</div><small>${name}</small><div class="row"><button>叠在实时画面上对位</button></div>`;
 d.querySelector('button').onclick=e=>{const on=key!==u;document.querySelectorAll('#shots button').forEach(x=>x.className='');key=on?u:'';$('ghost').src=u;$('ghost').style.display=on?'block':'none';e.target.className=on?'on':''};
 $('shots').prepend(d)}
document.querySelectorAll('[data-c]').forEach(b=>b.onclick=()=>{send(b.dataset.c);reset()});
$('light').onclick=()=>{send('light '+(light?0:1));reset()};$('reset').onclick=reset;$('save').onclick=save;
$('grid').onclick=()=>{$('grid').classList.toggle('on');grid()};
live.onclick=e=>{const r=live.getBoundingClientRect();px=(e.clientX-r.left)/r.width;py=(e.clientY-r.top)/r.height;reset()};
document.onkeydown=e=>{if(e.code==='Space'){e.preventDefault();save()}};
grid();loop();
</script></html>"""


def make_handler(cam):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def reply(self, code, body, ctype="text/plain; charset=utf-8", **headers):
            body = body if isinstance(body, bytes) else body.encode()
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            for k, v in headers.items():
                self.send_header(k.replace("_", "-"), str(v))
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def do_GET(self):
            path, _, query = self.path.partition("?")
            if path == "/":
                self.reply(200, PAGE, "text/html; charset=utf-8")
            elif path in ("/frame", "/frame.jpg"):
                try:
                    after = int(query.removeprefix("after=") or cam.seq)
                except ValueError:
                    return self.reply(400, "bad after")
                after = min(after, cam.seq)   # 脚本重启过，页面的序号会偏大
                frame, seq = cam.wait(after)
                if frame is None or seq <= after:
                    return self.reply(503, cam.status if cam.status != "ok" else "画面停了，等待恢复")
                self.reply(200, frame["jpg"], "image/jpeg", X_Seq=seq, X_Light=frame["light"],
                           X_Fps=f"{len(cam.times) / 3:.1f}", X_Bad=cam.bad)
            else:
                self.reply(404, "not found")

        def do_POST(self):
            origin = self.headers.get("Origin")
            if origin and origin != f"http://{self.headers.get('Host')}":
                return self.reply(403, "bad origin")
            size = int(self.headers.get("Content-Length") or 0)
            if size > MAX_JPEG:
                return self.reply(413, "too large")
            body = self.rfile.read(size)
            cmd = body[:40].decode(errors="replace") if self.path == "/cmd" else ""
            if cmd and (cmd in COMMANDS or TUNING.fullmatch(cmd)):
                cam.outbox.append(cmd)
                self.reply(200, "ok")
            elif self.path == "/save" and body[:2] == b"\xff\xd8":
                SHOTS.mkdir(exist_ok=True)
                name = datetime.now().strftime("%Y%m%d-%H%M%S-%f")[:-3] + ".jpg"
                (SHOTS / name).write_bytes(body)
                self.reply(200, json.dumps({"name": name}), "application/json")
            else:
                self.reply(400, "bad request")
    return Handler


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", help="串口，默认自动找原生 USB 口")
    ap.add_argument("--http", type=int, default=8088)
    a = ap.parse_args()
    server = ThreadingHTTPServer(("127.0.0.1", a.http), make_handler(Camera(a.port)))
    server.daemon_threads = True
    print(f"打开 http://localhost:{a.http}，按 Ctrl+C 退出", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        sys.exit(0)


if __name__ == "__main__":
    main()
