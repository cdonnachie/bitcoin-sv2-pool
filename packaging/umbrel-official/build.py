#!/usr/bin/env python3
"""Regenerates the official App Store package from the community one.

Run from the repository root after changing anything under packaging/umbrel/sv2-pool:

    python3 packaging/umbrel-official/build.py

The compose file and exports.sh are byte-identical copies; CI fails if they drift. Only
the manifest differs, and only in metadata: no icon or installSize (no app in the official
store sets either), empty releaseNotes, and the field order the packaging skill prescribes.
"""
import io
import os
import re
import shutil

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
SRC = os.path.join(ROOT, 'packaging', 'umbrel', 'sv2-pool')
DST = os.path.join(HERE, 'sv2-pool')

src = io.open(os.path.join(SRC, 'umbrel-app.yml'), encoding='utf-8').read()


def block(name):
    """The whole `name:` block, including its continuation lines."""
    match = re.search(r'^' + name + r':.*?(?=^[a-zA-Z#]|\Z)', src, re.M | re.S)
    if not match:
        raise SystemExit('missing block: ' + name)
    lines = match.group(0).rstrip('\n').split('\n')
    while lines and (lines[-1].strip() == '' or lines[-1].lstrip().startswith('#')):
        lines.pop()
    return '\n'.join(lines)


def value(name):
    match = re.search(r'^' + name + r':[ \t]*(.*)$', src, re.M)
    if not match:
        raise SystemExit('missing value: ' + name)
    return match.group(1).strip()


def strip_comments(text):
    """The source comments explain packaging decisions; the submission reads as metadata."""
    return '\n'.join(l for l in text.split('\n') if not l.lstrip().startswith('#'))


parts = [
    'manifestVersion: ' + value('manifestVersion'),
    'id: ' + value('id'),
    block('storage'),
    strip_comments(block('environment')),
    'category: ' + value('category'),
    'name: ' + value('name'),
    'version: ' + value('version'),
    'tagline: ' + value('tagline'),
    block('description'),
    'releaseNotes: ""',
    '',
    'developer: ' + value('developer'),
    'website: ' + value('website'),
    block('dependencies'),
    'repo: ' + value('repo'),
    'support: ' + value('support'),
    '',
    'port: ' + value('port'),
    'gallery: []',
    'path: ' + value('path'),
    '',
    'defaultUsername: ' + value('defaultUsername'),
    'defaultPassword: ' + value('defaultPassword'),
    '',
    strip_comments(block('widgets')),
    '',
    'submitter: ' + value('submitter'),
    # Filled in once the pull request exists; the packaging skill requires the PR URL.
    'submission: ""',
]

os.makedirs(DST, exist_ok=True)
io.open(os.path.join(DST, 'umbrel-app.yml'), 'w', encoding='utf-8', newline='\n').write(
    '\n'.join(parts).rstrip('\n') + '\n'
)

for name in ('docker-compose.yml', 'exports.sh'):
    shutil.copyfile(os.path.join(SRC, name), os.path.join(DST, name))

# Empty bind-mount sources, the documented convention for App Store packages.
for folder in ('pool', 'pool-logs', 'dashboard', 'prometheus'):
    path = os.path.join(DST, 'data', folder)
    os.makedirs(path, exist_ok=True)
    io.open(os.path.join(path, '.gitkeep'), 'w', encoding='utf-8', newline='\n').write('')

print('regenerated ' + os.path.relpath(DST, ROOT).replace(os.sep, '/'))
