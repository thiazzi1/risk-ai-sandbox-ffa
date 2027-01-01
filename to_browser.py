"""python to_browser.py net.pt out.bin [round cap it was trained with]   One file for the sandbox: a JSON header, the odds tables (float32) and the weights (float16)."""
import json, struct, sys, numpy as np, torch
c = torch.load(sys.argv[1], map_location='cpu', weights_only=False); m = json.load(open('meta.json')); cap = int(sys.argv[3]) if len(sys.argv) > 3 else 200
blob, idx = b'', {}
for k in ('P', 'ES', 'ED', 'WS', 'TP'): a = np.array(m[k], np.float32); idx['T.' + k] = [len(blob), 4, list(a.shape)]; blob += a.tobytes()
for k, v in c['sd'].items(): a = v.float().numpy().astype(np.float16); idx[k] = [len(blob), 2, list(a.shape)]; blob += a.tobytes() + b'\0' * (-a.nbytes % 4)
h = json.dumps(dict(cfg=c['cfg'], cap=cap, adj=m['adj'], conts=[dict(m=x['m'], bonus=x['bonus']) for x in m['conts']], L=m['L'], REC=m['REC'], idx=idx)).encode(); h += b' ' * (-(len(h) + 4) % 4)
open(sys.argv[2], 'wb').write(struct.pack('<i', len(h)) + h + blob); print(sys.argv[2], 4 + len(h) + len(blob), 'bytes')
