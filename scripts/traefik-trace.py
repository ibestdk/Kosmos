#!/usr/bin/env python3
"""Forward Traefik JSON lines from standard input to KOSMOS."""
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

url = os.environ['KOSMOS_URL'].rstrip('/') + '/api/v1/ingest/traefik'
key = os.environ['KOSMOS_INGESTION_KEY']
for line in sys.stdin:
    try:
        record = json.loads(line)
        request_id = record.get('request_X-Request-Id') or record.get('request_X-Request-ID')
        if not request_id:
            continue
        backend = record.get('ServiceAddr') or urlsplit(record['ServiceURL']).netloc
        payload = {'eventId': hashlib.sha256(line.encode()).hexdigest(),
                   'occurredAt': record['StartUTC'], 'requestId': request_id,
                   'clientIp': record['ClientHost'], 'host': record['RequestHost'],
                   'router': record['RouterName'], 'service': record['ServiceName'],
                   'backendAddress': backend,
                   'status': record['DownstreamStatus'], 'durationMs': record['Duration'] / 1000000}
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
        print('Traffic log delivery failed:', type(error).__name__, file=sys.stderr)
        sys.exit(1)
