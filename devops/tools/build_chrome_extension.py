#!/usr/bin/env python3
"""
build_chrome_extension.py
Prepares the "Songbook Key Shift" Chrome/Edge extension (devops/chrome-extension/).

The extension runs app/src/youtube-pitch-frame.js -- the same script the Android
shell injects -- inside YouTube embeds. This copies that file into the extension
folder, so the folder can be loaded unpacked (chrome://extensions > Developer
mode > Load unpacked), and zips the folder for the Chrome Web Store and Edge
Add-ons.

Whenever the packaged files differ from the last package, the patch number of
`version` in manifest.json goes up by one, because the stores refuse an upload
that does not raise the version. packaged-version.json records the version and
a hash of what went into it; commit both files with the change. The deploy and
release scripts in devops/scripts run this, so the zip never lags the app.
"""

import glob
import hashlib
import json
import os
import re
import shutil
import sys
import zipfile

TEXT_EXTENSIONS = ('.js', '.json', '.html', '.css')


def packaged_files(manifest):
    files = list(manifest.get('icons', {}).values())
    background = manifest.get('background', {}).get('service_worker')
    if background:
        files.append(background)
    for entry in manifest.get('content_scripts', []):
        files += entry.get('js', [])
    return list(dict.fromkeys(files))


def contents_hash(ext_dir, manifest, files):
    """Hash of everything packaged except the version itself; line endings are
    normalized so a checkout with CRLF hashes the same as one with LF."""
    digest = hashlib.sha256()
    unversioned = {k: v for k, v in manifest.items() if k != 'version'}
    digest.update(json.dumps(unversioned, sort_keys=True).encode('utf-8'))
    for path in sorted(files):
        with open(os.path.join(ext_dir, path), 'rb') as f:
            data = f.read()
        if path.endswith(TEXT_EXTENSIONS):
            data = data.replace(b'\r\n', b'\n')
        digest.update(b'\0' + path.encode('utf-8') + b'\0' + data)
    return digest.hexdigest()


def version_tuple(version):
    return tuple(int(p) for p in version.split('.'))


def main():
    script_dir = os.path.dirname(os.path.abspath(__file__))
    project_root = os.path.dirname(os.path.dirname(script_dir))
    ext_dir = os.path.join(project_root, 'devops', 'chrome-extension')
    output_dir = os.path.join(project_root, 'devops', 'output')
    frame_script = os.path.join(project_root, 'app', 'src', 'youtube-pitch-frame.js')
    manifest_path = os.path.join(ext_dir, 'manifest.json')
    record_path = os.path.join(ext_dir, 'packaged-version.json')

    shutil.copy2(frame_script, os.path.join(ext_dir, 'youtube-pitch-frame.js'))
    print(f"Copied {os.path.relpath(frame_script, project_root)} into the extension")

    with open(manifest_path, encoding='utf-8') as f:
        manifest_text = f.read()
    manifest = json.loads(manifest_text)
    files = packaged_files(manifest)
    missing = [p for p in files if not os.path.isfile(os.path.join(ext_dir, p))]
    if missing:
        print(f"Error: manifest.json references missing files: {', '.join(missing)}")
        return 1

    fingerprint = contents_hash(ext_dir, manifest, files)
    record = None
    if os.path.isfile(record_path):
        with open(record_path, encoding='utf-8') as f:
            record = json.load(f)

    version = manifest['version']
    content_changed = not record or record.get('contents_sha256') != fingerprint
    if record and content_changed and version_tuple(version) <= version_tuple(record['version']):
        parts = list(version_tuple(record['version']))
        parts[-1] += 1
        version = '.'.join(str(p) for p in parts)
        # Edit the version in place so the rest of the file keeps its layout.
        manifest_text = re.sub(r'("version"\s*:\s*")[^"]*(")', rf'\g<1>{version}\g<2>',
                               manifest_text, count=1)
        with open(manifest_path, 'w', encoding='utf-8', newline='\n') as f:
            f.write(manifest_text)
    new_package = content_changed or record.get('version') != version
    if new_package:
        with open(record_path, 'w', encoding='utf-8', newline='\n') as f:
            json.dump({
                'note': 'Written by devops/tools/build_chrome_extension.py: the last packaged '
                        'version and a hash of its files. Commit it with manifest.json.',
                'version': version,
                'contents_sha256': fingerprint,
            }, f, indent=2)
            f.write('\n')

    os.makedirs(output_dir, exist_ok=True)
    zip_name = f"songbook-key-shift-{version}.zip"
    # Only the current package stays, so there is never a choice of which zip to upload.
    for old in glob.glob(os.path.join(output_dir, 'songbook-key-shift-*.zip')):
        if os.path.basename(old) != zip_name:
            os.remove(old)
    zip_path = os.path.join(output_dir, zip_name)
    with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as zf:
        for path in ['manifest.json'] + files:
            zf.write(os.path.join(ext_dir, path), path)
    rel_zip = os.path.relpath(zip_path, project_root)
    print(f"Wrote {rel_zip} ({len(files) + 1} files)")

    if new_package:
        print()
        print(f"  NEW EXTENSION VERSION {version}")
        print(f"  Upload {rel_zip} to the Chrome Web Store (and Edge Add-ons)")
        print("  and commit manifest.json and packaged-version.json.")
        print("  After the store's review, installed copies update by themselves.")
        print()
    else:
        print(f"Extension version {version}: unchanged since it was last packaged.")
    return 0


if __name__ == '__main__':
    sys.exit(main())
