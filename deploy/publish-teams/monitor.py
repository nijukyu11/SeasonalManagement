"""Independent channel watchdog. Both endpoints are operator-managed curl credentials."""
import json
import os
from pathlib import Path
import subprocess


def post(config, payload):
    result = subprocess.run([
        '/usr/bin/curl', '--disable', '--silent', '--fail', '--max-time', '10',
        '--proto', '=https', '--config', str(Path(os.environ['CREDENTIALS_DIRECTORY']) / config),
        '--header', 'Content-Type: application/json', '--data-binary', '@-', '--write-out', '\n%{http_code}',
    ], input=json.dumps(payload).encode(), capture_output=True, check=True)
    body, status = result.stdout.rsplit(b'\n', 1)
    if not 200 <= int(status) < 300:
        raise RuntimeError('Monitoring endpoint rejected request')
    return body


def check(state):
    alerts = json.loads(post('health.conf', {}))
    previous = set(state.read_text().splitlines()) if state.exists() else set()
    current = set()
    for alert in alerts:
        incident = f"{alert['versionId']}:{alert['partIndex']}:{alert['status']}:{alert['incident']}"
        current.add(incident)
        if incident in previous:
            continue
        post('ops.conf', {'text': (
            f"Seasonal Teams: {alert['status']} · version {alert['versionId']} · part {alert['partIndex']} "
            f"· step {alert['step'] or 'pending'} · wait {alert['waitSeconds']}s"
        )})
        with state.open('a') as stream:
            stream.write(incident + '\n')
    if previous - current:
        state.write_text(''.join(key + '\n' for key in sorted(current)))

if __name__ == '__main__':
    check(Path(os.environ['STATE_DIRECTORY']) / 'incident')
