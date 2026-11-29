(() => {
  const $ = selector => document.querySelector(selector);
  const toast = message => {
    const el = $('#toast');
    el.textContent = message;
    el.classList.add('show');
    setTimeout(() => el.classList.remove('show'), 3200);
  };
  const draftKey = 'melesat.patient.draft.v2';
  const codeKey = 'melesat.patient.tracking-code.v2';
  const qrTokenKey = 'melesat.patient.qr-token.v1';
  let serviceAreas = [];
  let activeTrackingValue = '';
  let trackingTimer = 0;
  let trackingBusy = false;

  async function call(name, data = {}) {
    const { patientCall } = await import('../assets/patient.js');
    return patientCall(name, data);
  }

  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
  const money = value => `Rp ${Number(value || 0).toLocaleString('id-ID')}`;
  const dateText = value => {
    if (!value) return 'Belum tercatat';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Belum tercatat' : date.toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
  };
  function areaLabel(area) { return `${area.village} • ${area.district} • ${area.regency}`; }

  function areaFeeInfo(area) {
    const policy = String(area.feePolicy || '').toUpperCase();
    const baseFee = Number(area.baseDeliveryFee || area.patientFee || 0);
    const subsidy = Number(area.subsidyAmount || 0);
    const payable = Number(area.patientFee || 0);
    if (policy === 'GRATIS') return { tier: 'GRATIS', detail: money(0), summary: `GRATIS • ${money(0)}`, note: 'Pasien tidak dikenakan biaya pengantaran.' };
    if (policy === 'SUBSIDI') return { tier: 'SUBSIDI', detail: money(payable), summary: `SUBSIDI • Tarif ${money(baseFee)} − subsidi ${money(subsidy)} = ${money(payable)}`, note: payable > 0 ? 'Biaya setelah subsidi dibayar langsung di Farmasi. Kurir tidak menerima pembayaran.' : 'Biaya pasien ditanggung penuh subsidi; Kurir tidak menerima pembayaran.' };
    return { tier: 'BERBAYAR', detail: money(payable), summary: `BERBAYAR • ${money(payable)}`, note: 'Biaya dibayar langsung di Farmasi. Kurir tidak menerima pembayaran.' };
  }

  function renderAreaSuggestions(query = '', forceOpen = false) {
    const list = $('#area-results');
    const selected = serviceAreas.find(area => String(area.areaKey) === String($('#area-key').value || ''));
    const rawTerm = query.trim();
    const term = (forceOpen && selected && rawTerm === areaLabel(selected) ? '' : rawTerm).toLocaleLowerCase('id');
    const matches = serviceAreas
      .filter(area => !term || areaLabel(area).toLocaleLowerCase('id').includes(term))
      .sort((a, b) => String(a.village || '').localeCompare(String(b.village || ''), 'id'))
      .slice(0, 30);
    if (!matches.length) {
      list.innerHTML = (term || forceOpen) ? `<div class="area-empty">${serviceAreas.length ? 'Wilayah tidak ditemukan. Periksa ejaan atau hubungi Farmasi.' : 'Daftar wilayah belum tersedia. Coba muat ulang beberapa saat lagi.'}</div>` : '';
      list.classList.toggle('hidden', !(term || forceOpen));
      $('#area-search').setAttribute('aria-expanded', String(Boolean(term || forceOpen)));
      return;
    }
    list.innerHTML = matches.map(area => {
      const info = areaFeeInfo(area);
      const key = esc(area.areaKey);
      return `<button type="button" class="area-option" role="option" data-area-key="${key}"><span class="area-option-main"><strong>${esc(area.village)}</strong><small>${esc(area.district)} • ${esc(area.regency)}</small></span><span class="area-option-cost area-${info.tier.toLowerCase()}"><b>${info.tier}</b><small>${esc(info.detail)}</small></span></button>`;
    }).join('');
    list.classList.remove('hidden');
    $('#area-search').setAttribute('aria-expanded', 'true');
  }

  function selectArea(area) {
    $('#area-search').value = areaLabel(area);
    $('#area-key').value = area.areaKey || '';
    updateArea();
  }

  function updateArea() {
    const label = $('#area-search').value.trim();
    const area = serviceAreas.find(item => areaLabel(item) === label);
    $('#area-key').value = area?.areaKey || '';
    const feeCard = $('#area-fee-card');
    if (area) {
      const info = areaFeeInfo(area);
      $('#area-fee').textContent = info.summary;
      $('#area-fee-note').textContent = info.note;
      feeCard.classList.remove('hidden');
      feeCard.classList.toggle('patient-fee-card--paid', Number(area.patientFee || 0) > 0);
      $('#area-results').classList.add('hidden');
      $('#area-search').setAttribute('aria-expanded', 'false');
    } else {
      $('#area-fee').textContent = 'Pilih wilayah untuk melihat biaya pengantaran.';
      $('#area-fee-note').textContent = 'Biaya pengantaran mengikuti ketentuan wilayah layanan.';
      feeCard.classList.add('hidden');
      feeCard.classList.remove('patient-fee-card--paid');
      renderAreaSuggestions(label);
    }
  }



  async function loadAreas() {
    const retry = $('#area-retry');
    const status = $('#area-load-status');
    retry.disabled = true;
    status.textContent = 'Memuat wilayah…';
    try {
      const result = await call('patientRegistrationAreas');
      serviceAreas = result.areas || [];
      updateArea();
      status.textContent = serviceAreas.length ? '' : 'Belum ada wilayah aktif.';
    } catch {
      status.textContent = 'Daftar wilayah gagal dimuat. Periksa koneksi lalu coba lagi.';
    } finally {
      retry.disabled = false;
      retry.hidden = !status.textContent;
    }
  }

  $('#area-retry').addEventListener('click', loadAreas);

  // Persist only an opaque attempt key and a digest in this tab across reloads.
  const attemptKey = 'melesat.pending-submission.v1';
  let pendingAttempt;
  let cooldownUntil=0, cooldownTimer=0, registrationBusy=false;
  const formNode=$('#registration-form'), submitButton=$('#submit');
  try { pendingAttempt = JSON.parse(sessionStorage.getItem(attemptKey) || 'null'); } catch {}
  const ownership = typeof BroadcastChannel === 'function' ? new BroadcastChannel('melesat-patient-attempt-owner-v4') : null;
  const documentId=crypto.randomUUID();
  let ownsAttempt=false, ownershipReady=Promise.resolve(), ownershipMarker='', clonedSignature='';
  async function markerFor(id){const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('melesat-tab:'+id));return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');}
  function clearAttempt(){pendingAttempt=null;ownsAttempt=false;try{sessionStorage.removeItem(attemptKey);}catch{}}
  if(ownership){
    ownership.onmessage=({data:m})=>{
      if(!m||m.sender===documentId||!pendingAttempt||!ownershipMarker||m.marker!==ownershipMarker)return;
      if(m.type==='probe'&&ownsAttempt)ownership.postMessage({type:'owned',marker:m.marker,sender:documentId,target:m.sender});
      if(m.type==='owned'&&m.target===documentId&&!ownsAttempt){clonedSignature=pendingAttempt.signature;clearAttempt();}
    };
    if(pendingAttempt?.id){ownershipReady=markerFor(pendingAttempt.id).then(marker=>new Promise(resolve=>{
      ownershipMarker=marker;ownership.postMessage({type:'probe',marker,sender:documentId});
      setTimeout(()=>{ownsAttempt=Boolean(pendingAttempt);resolve();},250);
    }));}
  }else ownsAttempt=Boolean(pendingAttempt);
  async function submissionKey(payload) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payload)));
    const signature = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
    if(clonedSignature&&clonedSignature===signature)throw new Error('Pendaftaran ini sedang diperiksa di tab asal. Gunakan tab tersebut.');
    if (pendingAttempt && pendingAttempt.signature !== signature) throw new Error("Pendaftaran sebelumnya belum terkonfirmasi. Gunakan isian yang sama untuk memulihkan kode; hubungi Farmasi jika perlu koreksi.");
    if (pendingAttempt?.signature !== signature) {
      pendingAttempt = { signature, id: crypto.randomUUID() }; ownsAttempt=true; ownershipMarker=await markerFor(pendingAttempt.id);
      try { sessionStorage.setItem(attemptKey, JSON.stringify(pendingAttempt)); } catch {}
    }
    return pendingAttempt.id;
  }

  function renderTimeline(events = []) {
    if (!events.length) return '<p class="timeline-empty">Riwayat tahapan belum tersedia.</p>';
    const labels = { completed: 'Selesai', current: 'Sedang berlangsung', pending: 'Menunggu', delayed: 'Belum berhasil' };
    return `<ol class="timeline">${events.map(event => `
      <li class="timeline-item timeline-${esc(event.status)}">
        <span class="timeline-dot" aria-hidden="true"></span>
        <div class="timeline-content">
          <div class="timeline-heading"><strong>${esc(event.title)}</strong><span>${esc(labels[event.status] || 'Informasi')}</span></div>
          <small>${esc(dateText(event.at))}</small>
          ${event.detail ? `<p>${esc(event.detail)}</p>` : ''}
        </div>
      </li>`).join('')}</ol>`;
  }

  function renderTracking(result) {
    const status = `<div class="tracking-current"><strong>${esc(result.statusLabel || 'Status belum tersedia')}</strong><small>Terakhir diperbarui: ${esc(dateText(result.updatedAt))}</small></div>`;
    const packageCode = result.packageCode ? `<p class="package-code">Kode paket: <b>${esc(result.packageCode)}</b></p>` : '';
    const rejection = result.rejectionReason ? `<div class="delay-note"><strong>Informasi dari Farmasi</strong><p>${esc(result.rejectionReason)}</p></div>` : '';
    const trackingUntil = result.trackingAvailableUntil
      ? `<div class="policy-note"><strong>Akses pelacakan tersedia sampai ${esc(new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Makassar', dateStyle: 'long', timeStyle: 'short' }).format(new Date(new Date(result.trackingAvailableUntil).getTime() - 60000)))} WITA.</strong><p>Setelah batas waktu tersebut, akses pelacakan ditutup. Riwayat transaksi tetap tersimpan di sistem rumah sakit sesuai ketentuan retensi.</p></div>`
      : '';
    const identity = result.patientName ? `<p class="patient-identity">Nama pasien: <b>${esc(result.patientName)}</b></p>` : '';
    return `${status}${identity}${packageCode}${rejection}${trackingUntil}<section class="timeline-section"><h3>Perjalanan pendaftaran dan pengantaran</h3>${renderTimeline(result.timeline)}</section>`;
  }

  async function track(value) {
    const input = String(value || '').trim();
    const isCode = /^\d{6}$/.test(input);
    let result;
    try {
      result = await call('getPatientRegistrationStatus', isCode ? { code: input } : { trackingToken: input });
    } catch (error) {
      throw error;
    }
    $('#tracking-result').classList.remove('hidden');
    $('#tracking-result').innerHTML = renderTracking(result);
    $('#forget-token').classList.remove('hidden');
    return result;
  }

  function startTrackingRefresh(value) {
    activeTrackingValue = String(value || '').trim();
    if (trackingTimer) clearInterval(trackingTimer);
    if (!activeTrackingValue) return;
    let nextAllowed=0, failures=0;
    trackingTimer = setInterval(async () => {
      if(Date.now()<nextAllowed)return;
      if (document.visibilityState !== 'visible' || trackingBusy || !activeTrackingValue || $('#track').classList.contains('hidden') || $('#submit').disabled) return;
      trackingBusy = true;
      try {
        const result=await track(activeTrackingValue);failures=0;nextAllowed=0;if(["REJECTED","TERKIRIM","OBAT DITERIMA","AMBIL MANDIRI","LAYANAN DITUTUP"].includes(String(result.status||""))){clearInterval(trackingTimer);trackingTimer=0;}
      } catch(error) {if(error?.code==='EXPIRED'){clearInterval(trackingTimer);trackingTimer=0;}else{failures++;nextAllowed=Date.now()+Math.min(60000,8000*2**Math.min(failures,3));}}
      finally { trackingBusy = false; }
    }, 8000);
  }

  document.querySelectorAll('.tab').forEach(button => button.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(item => item.classList.toggle('active', item === button));
    $('#register').classList.toggle('hidden', button.dataset.tab !== 'register');
    $('#track').classList.toggle('hidden', button.dataset.tab !== 'track');
  }));

  $('#registration-form').addEventListener('input', event => {
    if (event.target.id === 'area-search') {
      $('#area-key').value = '';
      updateArea();
    }
  });
  $('#area-search').addEventListener('focus', () => renderAreaSuggestions($('#area-search').value, true));
  $('#area-toggle').addEventListener('click', () => {
    const list = $('#area-results');
    if (!list.classList.contains('hidden')) { list.classList.add('hidden'); $('#area-search').setAttribute('aria-expanded', 'false'); }
    else renderAreaSuggestions($('#area-search').value, true);
  });
  $('#area-results').addEventListener('click', event => {
    const button = event.target.closest('[data-area-key]');
    if (!button) return;
    const area = serviceAreas.find(item => String(item.areaKey) === String(button.dataset.areaKey));
    if (area) selectArea(area);
  });
  document.addEventListener('click', event => {
    if (event.target.closest('#area-search, #area-results, #area-toggle')) return;
    $('#area-results').classList.add('hidden');
    $('#area-search').setAttribute('aria-expanded', 'false');
  });

  function finishRegistration(result) {
    if(!/^\d{6}$/.test(result.trackingCode || '')) throw new Error('Kode pendaftaran belum terkonfirmasi.');
      clearAttempt();



      $('#tracking-token').value = result.trackingCode;
      startTrackingRefresh(result.trackingCode);
      $('#tracking-result').classList.remove('hidden');
      $('#tracking-result').innerHTML = `<div class="tracking-current"><strong>${esc(result.statusLabel)}</strong><small>Pendaftaran diterima. Menunggu pemeriksaan Farmasi.</small></div><div class="tracking-code"><span>Kode pelacakan 6 angka</span><b>${esc(result.trackingCode)}</b><small>Simpan kode ini. Kode yang sama digunakan untuk pelacakan dan verifikasi penerimaan Kurir.</small></div><p class="track-help">Jika halaman tertutup, buka kembali menu Lacak Pendaftaran dan masukkan enam angka tersebut.</p>`;
      $('#forget-token').classList.remove('hidden');
      document.querySelector('[data-tab="track"]').click();
      toast('Pendaftaran berhasil dikirim. Simpan kode 6 angka Anda.');
      $('#registration-form').reset();
      $('#area-search').value = '';
      $('#area-key').value = '';
      updateArea();
  }
  function renderSubmitState(){
    const seconds=Math.max(0,Math.ceil((cooldownUntil-Date.now())/1000));
    if(registrationBusy)return;
    submitButton.disabled=seconds>0;
    submitButton.type=pendingAttempt?'button':'submit';
    submitButton.textContent=seconds?`Kirim pendaftaran (${seconds} dtk)`:pendingAttempt?'Periksa Status Pendaftaran':'Kirim pendaftaran';
    $('#registration-status').textContent=seconds?'Nomor HP baru saja digunakan. Isian tetap tersimpan di formulir. Tunggu sebelum mengirim kembali.':pendingAttempt?'Hasil pengiriman belum pasti. Periksa status; jika belum ditemukan, isian yang sama dapat dikirim kembali dengan identitas percobaan yang sama.':'';
    if(!seconds&&cooldownTimer){clearInterval(cooldownTimer);cooldownTimer=0;}
  }
  function formPayload(){const payload=Object.fromEntries(new FormData(formNode).entries());delete payload.latitude;delete payload.longitude;delete payload.landmark;delete payload.recipient;return payload;}
  function handleRegistrationError(error){
    const code=String(error?.code||'');
    if(['RATE_LIMIT','RATE_LIMITED'].includes(code)){
      clearAttempt();
      const seconds=Math.min(60,Math.max(1,Number(error?.data?.retryAfterSeconds)||60));
      cooldownUntil=Date.now()+seconds*1000;
      if(cooldownTimer)clearInterval(cooldownTimer);
      cooldownTimer=setInterval(renderSubmitState,250);
      toast('Nomor HP baru saja digunakan. Silakan tunggu sebelum mendaftarkan pasien berikutnya.');
    }else if(['INVALID_INPUT','INVALID_AREA','AREA_NOT_ACTIVE','BAD_REQUEST','FEE_CHANGED','ORIGIN_NOT_ALLOWED','INVALID_PHONE','SERVICE_AREA_NOT_FOUND','AREA_INACTIVE','SERVICE_AREA_INACTIVE','VALIDATION_REQUIRED','BAD_KEY'].includes(code)){
      // Explicit response before row creation; nothing to reconcile for this ID.
      clearAttempt();toast(error.message||'Periksa kembali isian.');
    }else toast(pendingAttempt?'Hasil belum pasti. Periksa status pendaftaran; jangan membuat pendaftaran baru.':error.message||'Pendaftaran belum dapat dikirim.');
  }
  async function submitOrRecover(recover=false){
    if(registrationBusy||Date.now()<cooldownUntil)return;
    registrationBusy=true;submitButton.disabled=true;
    await ownershipReady;
    submitButton.textContent=recover?'Memeriksa pendaftaran…':'Mengirim pendaftaran…';
    try{
      if(recover&&pendingAttempt){
        const receipt=await call('patientSubmissionReceipt',{requestId:pendingAttempt.id});
        if(receipt.status==='COMMITTED'&&receipt.result){finishRegistration(receipt.result);return;}
        // An unknown receipt is not failure. Replay only the identical submission, never a new UUID.
        if(!formNode.reportValidity()||!$('#area-key').value){toast('Hasil belum ditemukan. Isi kembali data yang sama untuk memeriksa pengiriman.');return;}
      }
      if(!formNode.reportValidity())return;
      const payload=formPayload();
      if(!payload.areaKey)throw new Error('Pilih desa/kelurahan dari hasil pencarian.');
      const id=await submissionKey(payload);
      const slow=setTimeout(()=>{submitButton.textContent='Memastikan pendaftaran diterima…';},3500);
      let result;try{result=await call('submitPatientRegistration',{payload,requestId:id});}finally{clearTimeout(slow);}
      finishRegistration(result);
    }catch(error){handleRegistrationError(error);}
    finally{registrationBusy=false;renderSubmitState();}
  }
  formNode.addEventListener('submit',event=>{event.preventDefault();void submitOrRecover(Boolean(pendingAttempt));});
  submitButton.addEventListener('click',()=>{if(submitButton.type==='button')void submitOrRecover(true);});
  // Never auto-reveal an inherited sessionStorage receipt in a duplicated tab.
  void ownershipReady.then(renderSubmitState);

  $('#track-form').addEventListener('submit', async event => {
    event.preventDefault();
    const code = $('#tracking-token').value.replace(/\D/g, '').slice(0, 6);
    if (!/^\d{6}$/.test(code)) return toast('Masukkan kode penerimaan 6 angka.');
    try {
      await track(code);

      startTrackingRefresh(code);
    } catch (error) {
      toast(error.message || 'Status belum dapat dimuat.');
    }
  });

  $('#forget-token').addEventListener('click', () => {


    activeTrackingValue = '';
    if (trackingTimer) clearInterval(trackingTimer);
    trackingTimer = 0;
    $('#tracking-token').value = '';
    $('#tracking-result').replaceChildren();
    $('#tracking-result').classList.add('hidden');
    $('#forget-token').classList.add('hidden');
    toast('Kode pelacakan dihapus dari perangkat ini.');
  });

  try {
    for (const key of [draftKey, codeKey, qrTokenKey]) localStorage.removeItem(key);
  } catch { /* Storage may be disabled on shared devices. */ }
  loadAreas();
  const queryToken = new URLSearchParams(location.search).get('t');
  if (queryToken) {
    history.replaceState(null, '', location.pathname);
    document.querySelector('[data-tab="track"]').click();
    track(queryToken).then(() => startTrackingRefresh(queryToken)).catch(error => toast(error.message));
  }
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
})();
