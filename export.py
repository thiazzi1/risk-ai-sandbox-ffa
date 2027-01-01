"""python export.py runs/ffa1/best.pt export     Shrinks a net to half precision and cuts it into text pieces (rebuild: cat part* | base64 -d > net.pt)."""
import base64, glob, hashlib, io, os, sys, torch
c = torch.load(sys.argv[1], map_location='cpu', weights_only=False); b = io.BytesIO()
torch.save(dict(cfg=c['cfg'], sd={k: v.half() if v.is_floating_point() else v for k, v in c['sd'].items()}), b); d = b.getvalue(); t = base64.b64encode(d).decode()
os.makedirs(sys.argv[2], exist_ok=True); [os.remove(f) for f in glob.glob(sys.argv[2] + '/part*')]
for i in range(0, len(t), 900000): open(f'{sys.argv[2]}/part{i // 900000:02d}', 'w').write(t[i:i + 900000])
open(sys.argv[2] + '/sha256', 'w').write(hashlib.sha256(d).hexdigest()); print(len(d), 'bytes', hashlib.sha256(d).hexdigest())
