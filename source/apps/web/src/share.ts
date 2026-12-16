import qrcode from 'qrcode-generator';

function get<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function isLanIpv4(value: string): boolean {
  return (
    /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value) &&
    value.split('.').every((part) => Number(part) <= 255 && String(Number(part)) === part) &&
    !/^(?:0|127)\./.test(value)
  );
}

interface LanAddress {
  name: string;
  address: string;
}

export function bindRoomShare(roomCode: string): void {
  const button = get<HTMLButtonElement>('room-code');
  const dialog = get<HTMLDialogElement>('room-share');
  const network = get<HTMLDivElement>('share-network');
  const choice = get<HTMLSelectElement>('share-network-choice');
  const custom = get<HTMLInputElement>('share-custom');
  const customLabel = get<HTMLLabelElement>('share-custom-label');
  const qr = get<HTMLImageElement>('share-qr');
  const url = get<HTMLInputElement>('share-url');
  const copy = get<HTMLButtonElement>('share-copy');
  const hint = get<HTMLParagraphElement>('share-hint');

  const localHost = /^(?:localhost|127\..+|\[::1\]|0\.0\.0\.0)$/.test(location.hostname);
  let loading = false;

  function render(): void {
    const manual = localHost && !choice.value;
    custom.classList.toggle('hidden', !manual);
    customLabel.classList.toggle('hidden', !manual);
    const address = manual ? custom.value.trim() : choice.value;
    const invite = new URL(location.href);
    invite.search = '';
    invite.hash = roomCode;
    const available = !localHost || isLanIpv4(address);
    if (localHost && available) invite.hostname = address;
    url.value = available ? invite.href : '';
    copy.disabled = !available;
    copy.textContent = '複製連結';
    qr.classList.toggle('hidden', !available);
    if (!available) {
      hint.textContent = '請填入開房電腦的區網 IP，可在啟動視窗的 Same Wi-Fi 那一行找到。';
      return;
    }

    try {
      const code = qrcode(0, 'M');
      code.addData(invite.href);
      code.make();
      qr.src = code.createDataURL(8, 32);
      hint.textContent =
        localHost || isLanIpv4(invite.hostname)
          ? '手機連上同一個 Wi-Fi 後掃描，房間碼會自動填入。'
          : '掃描後會開啟遊戲，並自動填入房間碼。';
    } catch {
      qr.classList.add('hidden');
      hint.textContent = '這個網址無法產生 QR Code，可以改用下方連結。';
    }
  }

  button.textContent = `房間 ${roomCode}`;
  button.onclick = async () => {
    if (dialog.open) return;
    dialog.showModal();
    if (!localHost || choice.options.length > 0) {
      render();
      return;
    }
    if (loading) return;
    loading = true;
    hint.textContent = '正在尋找手機可連線的區網網址…';
    copy.disabled = true;
    let addresses: LanAddress[] = [];
    try {
      const response = await fetch('/lan-addresses', { signal: AbortSignal.timeout(3000) });
      if (response.ok) addresses = (await response.json()) as LanAddress[];
    } catch {
      // Manual entry is available when the host cannot enumerate interfaces.
    } finally {
      loading = false;
    }
    const distinct = new Set<string>();
    for (const { name, address } of addresses) {
      if (!isLanIpv4(address) || distinct.has(address)) continue;
      distinct.add(address);
      choice.add(new Option(`${name} · ${address}`, address));
    }
    choice.add(new Option('手動輸入 IP 位址', ''));
    network.classList.remove('hidden');
    render();
  };
  choice.onchange = render;
  custom.oninput = render;
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(url.value);
      copy.textContent = '已複製';
    } catch {
      url.select();
      hint.textContent = '已選取連結，可長按或按 Ctrl+C 複製。';
    }
  };
}
