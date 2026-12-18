#!/usr/bin/env python3
"""Forward JSON application access logs from stdin to KOSMOS."""
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.request

url = os.environ['KOSMOS_URL'].rstrip('/') + '/api/v1/ingest/application-trace'
key = os.environ['KOSMOS_INGESTION_KEY']
asset = os.environ['KOSMOS_ASSET_ID']
for line in sys.stdin:
    try:
        record = json.loads(line)
        payload = {'eventId': hashlib.sha256(line.encode()).hexdigest(),
                   'requestId': record['requestId'], 'assetId': asset,
                   'occurredAt': record['occurredAt'], 'status': record.get('status')}
        request = urllib.request.Request(url, json.dumps(payload).encode(),
                                         {'Content-Type': 'application/json', 'X-Ingestion-Key': key})
        for attempt in range(5):
            try:
                with urllib.request.urlopen(request, timeout=10):
                    break
            except urllib.error.HTTPError as error:
                if (error.code < 500 and error.code != 429) or attempt == 4:
                    raise
                time.sleep(2 ** attempt)
            except urllib.error.URLError:
                if attempt == 4:
                    raise
                time.sleep(2 ** attempt)
    except (KeyError, ValueError, TypeError, urllib.error.URLError) as error:
        print('Application log delivery failed:', type(error).__name__, file=sys.stderr)
        sys.exit(1)
