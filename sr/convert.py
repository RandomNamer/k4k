# Convert a spandrel super-resolution model to a Core ML ML Program with a fixed input tile (fp16), for k4ksr.
# Usage: python convert.py <model.safetensors> <out.mlpackage> [tile=512]
# Needs torch 2.7, coremltools 9 and spandrel; FDAT's `qkv.unbind(0)` must be replaced by `qkv[0], qkv[1], qkv[2]`
# in spandrel's FDAT arch first (Core ML rejects that axis). Then: xcrun coremlcompiler compile <out> sr/models/
import sys, torch, numpy as np, coremltools as ct, spandrel
src, out = sys.argv[1], sys.argv[2]
T = int(sys.argv[3]) if len(sys.argv) > 3 else 512
m = spandrel.ModelLoader().load_from_file(src).model.eval().float()
class Wrap(torch.nn.Module):
    def __init__(s, m): super().__init__(); s.m = m
    def forward(s, x): return s.m(x).clamp(0, 1)
w = Wrap(m).eval(); x = torch.rand(1, 3, T, T)
with torch.inference_mode(): ref = w(x)
tr = torch.jit.trace(w, x, check_trace=False)
ml = ct.convert(tr, inputs=[ct.TensorType(name='x', shape=x.shape, dtype=np.float16)], outputs=[ct.TensorType(name='y', dtype=np.float16)],
                convert_to='mlprogram', compute_precision=ct.precision.FLOAT16, minimum_deployment_target=ct.target.macOS15)
ml.save(out)
y = ml.predict({'x': x.numpy().astype(np.float16)})['y'].astype(np.float32)
print(out, 'PSNR Core ML vs torch fp32:', round(float(10 * np.log10(1 / np.mean((y - ref.numpy()) ** 2))), 1), 'dB')
