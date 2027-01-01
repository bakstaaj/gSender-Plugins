from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import hashlib
import json

root=Path(__file__).resolve().parent
version=json.loads((root/'package.json').read_text())['version']
packages=[(f'carve-studio-v{version}.zip',['README.md','gsender-plugin.json','ui']),
          (f'carve-studio-standalone-v{version}.zip',['README-standalone.md','standalone-web'])]
for name,entries in packages:
    with ZipFile(root/name,'w',ZIP_DEFLATED) as archive:
        for entry in entries:
            path=root/entry
            for file in sorted(path.rglob('*')) if path.is_dir() else [path]:
                if file.is_file(): archive.write(file,file.relative_to(root))
(root/'SHA256SUMS.txt').write_text(''.join(f'{hashlib.sha256((root/name).read_bytes()).hexdigest()}  {name}\n' for name,_ in packages))
