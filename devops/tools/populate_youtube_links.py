#!/usr/bin/env python3
"""
populate_youtube_links.py
Sidecar script that scans songs_db/songbook_backup.json and automatically
populates `youtubeUrl` for songs that have BOTH a title (name) and an artist.

Uses only the Python standard library (no external dependencies).
"""

import argparse
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request

# Ensure UTF-8 stdout on Windows for Hebrew/non-ASCII song titles
if sys.stdout.encoding != 'utf-8':
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(os.path.dirname(SCRIPT_DIR))
DEFAULT_DB_PATH = os.path.join(PROJECT_ROOT, 'songs_db', 'songbook_backup.json')

PLACEHOLDER_ARTISTS = {
    '',
    'unknown',
    'unknown artist',
    'various',
    'various artists',
    'n/a',
    'none',
    '-',
}

USER_AGENT = (
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) '
    'AppleWebKit/537.36 (KHTML, like Gecko) '
    'Chrome/126.0.0.0 Safari/537.36'
)


def has_valid_title_and_artist(song):
    """Return (title, artist) if both are present and non-placeholder, else None."""
    title = (song.get('title') or '').strip()
    artist = (song.get('artist') or '').strip()
    if not title or not artist:
        return None
    if artist.lower() in PLACEHOLDER_ARTISTS:
        return None
    return title, artist


def extract_video_renderers(obj, out):
    """Recursively collect videoRenderer dicts from ytInitialData."""
    if isinstance(obj, dict):
        if 'videoRenderer' in obj and isinstance(obj['videoRenderer'], dict):
            out.append(obj['videoRenderer'])
        else:
            for val in obj.values():
                extract_video_renderers(val, out)
    elif isinstance(obj, list):
        for item in obj:
            extract_video_renderers(item, out)


def search_youtube_url(title, artist, timeout=15):
    """Search YouTube for `<title> <artist>` and return the top watch URL or None."""
    query = f'{title} {artist}'
    url = 'https://www.youtube.com/results?search_query=' + urllib.parse.quote(query)
    req = urllib.request.Request(
        url,
        headers={
            'User-Agent': USER_AGENT,
            'Accept-Language': 'en-US,en;q=0.9',
            'Cookie': 'CONSENT=YES+cb.20210328-17-p0.en+FX+000',
        },
    )

    with urllib.request.urlopen(req, timeout=timeout) as resp:
        html = resp.read().decode('utf-8', errors='ignore')

    # Primary: parse ytInitialData JSON
    m = re.search(r'var ytInitialData\s*=\s*(\{.*?\});\s*</script>', html, re.DOTALL)
    if m:
        try:
            data = json.loads(m.group(1))
            renderers = []
            extract_video_renderers(data, renderers)
            for vr in renderers:
                vid = vr.get('videoId')
                if not vid or not re.fullmatch(r'[A-Za-z0-9_-]{11}', vid):
                    continue
                # Skip YouTube Shorts if possible
                nav_url = (
                    vr.get('navigationEndpoint', {})
                    .get('commandMetadata', {})
                    .get('webCommandMetadata', {})
                    .get('url', '')
                )
                if '/shorts/' in nav_url:
                    continue
                return f'https://www.youtube.com/watch?v={vid}'
        except Exception:
            pass

    # Fallback: regex scan for first videoRenderer videoId
    ids = re.findall(r'"videoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})"', html)
    if ids:
        return f'https://www.youtube.com/watch?v={ids[0]}'
    return None


def save_songs_db(db_path, songs):
    """Atomically write the updated songs list back to disk."""
    tmp_path = db_path + '.tmp'
    with open(tmp_path, 'w', encoding='utf-8') as f:
        json.dump(songs, f, ensure_ascii=False, indent=2)
    os.replace(tmp_path, db_path)


def main():
    parser = argparse.ArgumentParser(
        description='Scan songs and populate youtubeUrl for songs with both title and artist.'
    )
    parser.add_argument('--db', default=DEFAULT_DB_PATH, help='Path to songbook_backup.json')
    parser.add_argument('--dry-run', action='store_true', help='Preview matches without saving')
    parser.add_argument('--overwrite', action='store_true', help='Re-fetch even if youtubeUrl exists')
    parser.add_argument('--limit', type=int, default=0, help='Max number of songs to query (0 = all)')
    parser.add_argument('--delay', type=float, default=0.8, help='Delay in seconds between requests')
    parser.add_argument(
        '--sync-app',
        action='store_true',
        help='After updating songbook_backup.json, run restore_backup.py to rebuild app/songs-data.js',
    )
    args = parser.parse_args()

    if not os.path.exists(args.db):
        print(f'Error: Database file not found: {args.db}')
        sys.exit(1)

    with open(args.db, 'r', encoding='utf-8') as f:
        songs = json.load(f)

    total = len(songs)
    eligible = 0
    skipped_missing_meta = 0
    skipped_existing = 0
    updated = 0
    failed = 0
    queried = 0

    print(f'Loaded {total} songs from {args.db}')

    for idx, song in enumerate(songs):
        pair = has_valid_title_and_artist(song)
        if not pair:
            skipped_missing_meta += 1
            continue

        eligible += 1
        title, artist = pair

        if (song.get('youtubeUrl') or '').strip() and not args.overwrite:
            skipped_existing += 1
            continue

        if args.limit and queried >= args.limit:
            break

        queried += 1
        try:
            yt_url = search_youtube_url(title, artist)
            if yt_url:
                print(f'[{idx + 1}/{total}] + {title} — {artist} -> {yt_url}')
                if not args.dry_run:
                    song['youtubeUrl'] = yt_url
                    updated += 1
                    if updated % 10 == 0:
                        save_songs_db(args.db, songs)
            else:
                print(f'[{idx + 1}/{total}] ? No match: {title} — {artist}')
                failed += 1
        except Exception as e:
            print(f'[{idx + 1}/{total}] ! Error for {title} — {artist}: {e}')
            failed += 1

        if args.delay > 0:
            time.sleep(args.delay)

    if not args.dry_run and updated > 0:
        save_songs_db(args.db, songs)
        print(f'\nSaved {updated} new YouTube links to {args.db}')

    print(
        f'\nSummary: total={total}, eligible(title+artist)={eligible}, '
        f'skipped_no_title_or_artist={skipped_missing_meta}, '
        f'skipped_existing={skipped_existing}, queried={queried}, '
        f'updated={updated}, failed={failed}'
    )

    if args.sync_app and not args.dry_run and updated > 0:
        print('\nSyncing updated database to app/songs-data.js...')
        if SCRIPT_DIR not in sys.path:
            sys.path.append(SCRIPT_DIR)
        import restore_backup
        restore_backup.main()


if __name__ == '__main__':
    main()
