import os
os.environ['HF_HUB_DISABLE_XET'] = '1'
os.environ.setdefault('HF_HOME', r'D:\code\personal\sonora\sonora-app\runtime\backend\models')
os.environ.setdefault('HUGGINGFACE_HUB_CACHE', r'D:\code\personal\sonora\sonora-app\runtime\backend\models\hub')
os.environ.setdefault('HF_HUB_DISABLE_SYMLINKS', '1')
from huggingface_hub import hf_hub_download
print('downloading model.pth via HTTP…', flush=True)
p = hf_hub_download('suhaibrashid17/XTTS-v2-Urdu-FT', 'model.pth')
print('model.pth', p, os.path.getsize(p), flush=True)
for f in ('config.json','vocab.json','tokenizer.py'):
    q = hf_hub_download('suhaibrashid17/XTTS-v2-Urdu-FT', f)
    print(f, os.path.getsize(q), flush=True)
for f in ('dvae.pth','mel_stats.pth'):
    q = hf_hub_download('coqui/XTTS-v2', f)
    print('aux', f, os.path.getsize(q), flush=True)
print('DONE', flush=True)