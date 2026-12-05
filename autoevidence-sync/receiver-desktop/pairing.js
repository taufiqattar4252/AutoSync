const qrImageEl = document.getElementById('qrImage');
const stoppedTextEl = document.getElementById('stoppedText');
const hostPortEl = document.getElementById('hostPort');
const employeeIdEl = document.getElementById('employeeId');
const tokenShortEl = document.getElementById('tokenShort');
const jsonTextEl = document.getElementById('jsonText');
const regenBtn = document.getElementById('regenBtn');
const closeBtn = document.getElementById('closeBtn');

function render(payload) {
  if (!payload || !payload.running || !payload.pairingInfo) {
    qrImageEl.style.display = 'none';
    stoppedTextEl.style.display = 'block';
    hostPortEl.textContent = 'Stopped';
    employeeIdEl.textContent = '—';
    tokenShortEl.textContent = '—';
    jsonTextEl.textContent = 'Receiver is stopped.';
    regenBtn.disabled = true;
    return;
  }

  const { pairingInfo, qrDataUrl } = payload;
  qrImageEl.src = qrDataUrl || '';
  qrImageEl.style.display = 'block';
  stoppedTextEl.style.display = 'none';

  hostPortEl.textContent = `${pairingInfo.host}:${pairingInfo.port}`;
  employeeIdEl.textContent = pairingInfo.employeeId;
  tokenShortEl.textContent = `${pairingInfo.token.slice(0, 12)}...`;
  jsonTextEl.textContent = JSON.stringify(pairingInfo);
  regenBtn.disabled = false;
}

regenBtn.addEventListener('click', async () => {
  regenBtn.disabled = true;
  try {
    const updated = await window.pairingApi.regenerateToken();
    render(updated);
  } finally {
    regenBtn.disabled = false;
  }
});

closeBtn.addEventListener('click', () => {
  window.pairingApi.closeWindow();
});

window.pairingApi.onPairingUpdated((payload) => {
  render(payload);
});

window.pairingApi.getPairingData().then(render);
