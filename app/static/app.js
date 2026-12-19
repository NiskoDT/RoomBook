(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);

  // Nama field dari API Anggota 3. Ubah di sini kalau kontraknya berbeda.
  const pick = {
    pod: (d) => d && (d.pod ?? d.pod_name ?? d.hostname ?? d.served_by),
    user: (d) => d && (d.user ?? d),
    stats: (s) => ({
      total: s.total_equipment ?? s.total_equipments ?? s.total,
      active: s.active_bookings ?? s.active,
      util: s.utilization_rate ?? s.utilization,
      perEquipment: s.per_equipment ?? s.by_equipment ?? s.usage ?? [],
    }),
    usageRow: (r) => ({
      label: r.code ?? r.equipment ?? r.name,
      count: r.count ?? r.active_bookings ?? r.bookings ?? 0,
    }),
  };

  const state = {
    user: null, equipments: [], bookings: [], editing: null, pendingDelete: null,
    month: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
    day: ymd0(), tab: 'active',
  };
  function ymd0() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const recurring = (b) => !/^\d{4}-/.test(b.start_time);
  const dayOf = (b) => (recurring(b) ? '' : toInput(b.start_time).slice(0, 10));

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) el.append(kid instanceof Node ? kid : String(kid ?? ''));
    return el;
  }

  function errorText(data, status) {
    const e = data && (data.error ?? data.detail);
    if (typeof e === 'string') return e;
    if (e && typeof e.message === 'string') return e.message;
    if (Array.isArray(e) && e[0] && e[0].msg) return e[0].msg;
    return `Permintaan gagal (kode ${status}).`;
  }

  function setPod(name) {
    if (name) $('#pod').textContent = name;
  }

  async function api(path, method = 'GET', body) {
    const res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch (_) { /* respons tanpa body */ }
    setPod(pick.pod(data) || res.headers.get('X-Pod-Name'));
    if (!res.ok) {
      if (res.status === 401 && path !== '/api/login') endSession();
      throw new Error(errorText(data, res.status));
    }
    return data;
  }

  const listOf = (d) => (d && d.items) || (Array.isArray(d) ? d : []);

  const fmt = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const fmtTime = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false });
  const toDate = (s) => new Date(String(s).replace(' ', 'T'));
  const toInput = (s) => String(s).replace(' ', 'T').slice(0, 16);

  function schedule(b) {
    if (recurring(b)) return `Setiap hari, ${b.start_time} sampai ${b.end_time}`;
    const a = toDate(b.start_time), z = toDate(b.end_time);
    if (isNaN(a) || isNaN(z)) return `${b.start_time} sampai ${b.end_time}`;
    const sameDay = a.toDateString() === z.toDateString();
    return `${fmt.format(a)} sampai ${sameDay ? fmtTime.format(z) : fmt.format(z)}`;
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.hidden = true; }, 4000);
  }

  function showAlert(msg) {
    $('#alert-text').textContent = msg;
    $('#alert').hidden = !msg;
  }

  function showView() {
    const logged = !!state.user;
    $('#login-view').hidden = logged;
    $('#app-view').hidden = !logged;
    $('#logout').hidden = !logged;
    $('#who').hidden = !logged;
    $('#avatar').hidden = !logged;
    if (logged) {
      const u = state.user;
      $('#who').textContent = `${u.full_name || u.username} (${u.role === 'admin' ? 'admin' : 'pengguna'})`;
    }
    $('#col-user').hidden = !(logged && state.user.role === 'admin');
    if (logged) {
      const name = state.user.full_name || state.user.username;
      $('#avatar').textContent = name.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
    }
  }

  function endSession() {
    state.user = null;
    state.equipments = [];
    state.bookings = [];
    sessionStorage.removeItem('rb_user');
    showView();
  }

  const isAdmin = () => state.user && state.user.role === 'admin';
  const activeBookings = () => state.bookings.filter((b) => b.status === 'active');

  const STATUS_LABEL = { available: 'Tersedia', reserved: 'Dipesan', maintenance: 'Maintenance' };

  function renderStats(raw, ready) {
    const s = pick.stats(raw || {});
    $('#st-total').textContent = s.total ?? state.equipments.length;
    $('#st-active').textContent = s.active ?? activeBookings().length;
    $('#st-util').textContent = s.util == null ? '-' : `${Math.round(s.util)}%`;
    $('#st-db').textContent = ready ? 'Siap' : 'Tidak siap';
    $('#ringkasan').setAttribute('aria-busy', 'false');

    let rows = (s.perEquipment || []).map(pick.usageRow);
    if (!rows.length) {
      rows = state.equipments.map((e) => ({
        label: e.code,
        count: activeBookings().filter((b) => b.equipment_id === e.id).length,
      }));
    }
    const max = Math.max(1, ...rows.map((r) => r.count));
    const total = rows.reduce((n, r) => n + r.count, 0);
    $('#chart-empty').hidden = total > 0;
    $('#chart').replaceChildren(...rows.map((r) =>
      h('li', {},
        h('span', {}, r.label),
        h('span', { class: 'bar-track', 'aria-hidden': 'true' },
          h('span', { class: 'bar', style: `display:block;width:${(r.count / max) * 100}%` })),
        h('span', { class: 'n' }, r.count))));
  }

  function renderCatalog() {
    const list = state.equipments;
    $('#catalog-state').hidden = list.length > 0;
    $('#catalog-state').textContent = 'Belum ada alat terdaftar di database.';
    $('#catalog').replaceChildren(...list.map((e) => {
      const free = e.status === 'available';
      return h('article', { class: 'card' },
        h('span', { class: 'code' }, e.code),
        h('span', {}, e.name),
        h('span', { class: 'meta' }, e.category),
        h('span', { class: `badge ${e.status}` }, STATUS_LABEL[e.status] || e.status),
        free
          ? h('button', { class: 'btn primary', type: 'button', onclick: () => openBooking(null, e.id) }, `Reserve ${e.code}`)
          : h('button', { class: 'btn quiet', type: 'button', onclick: () => openView(e) }, `View ${e.code}`));
    }));
  }

  function renderCalendar() {
    const m = state.month;
    $('#cal-title').textContent = new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric' }).format(m);
    const busy = new Set(activeBookings().map(dayOf));
    const today = ymd(new Date());
    const lead = (m.getDay() + 6) % 7;
    const last = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
    const cells = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'].map((d) => h('span', { class: 'dow' }, d));
    for (let i = 0; i < lead; i++) cells.push(h('span'));
    for (let d = 1; d <= last; d++) {
      const key = ymd(new Date(m.getFullYear(), m.getMonth(), d));
      const full = new Intl.DateTimeFormat('id-ID', { dateStyle: 'long' }).format(new Date(`${key}T00:00`));
      cells.push(h('button', {
        class: `day${key === today ? ' today' : ''}${busy.has(key) ? ' busy' : ''}`,
        type: 'button', 'aria-pressed': String(state.day === key),
        'aria-label': busy.has(key) ? `${full}, ada booking aktif` : full,
        onclick: () => { state.day = key; renderCalendar(); },
      }, d));
    }
    $('#cal').replaceChildren(...cells);
    renderDaily();
  }

  function renderDaily() {
    const key = state.day || ymd(new Date());
    const rows = activeBookings().filter((b) => recurring(b) || dayOf(b) === key)
      .sort((a, b) => toInput(a.start_time).slice(-5).localeCompare(toInput(b.start_time).slice(-5)));
    $('#daily-date').textContent = new Intl.DateTimeFormat('id-ID', { dateStyle: 'full' }).format(new Date(`${key}T00:00`));
    $('#daily').replaceChildren(...(rows.length
      ? rows.map((b) => h('li', {},
          h('strong', {}, `${toInput(b.start_time).slice(-5)} - ${toInput(b.end_time).slice(-5)}`),
          recurring(b) ? h('span', { class: 'meta' }, 'Setiap hari') : '',
          h('span', {}, b.equipment),
          h('span', { class: 'meta' }, b.purpose)))
      : [h('li', { class: 'meta' }, 'Tidak ada jadwal pada tanggal ini.')]));
  }

  function renderBookings() {
    const admin = isAdmin();
    const isActive = state.tab === 'active';
    const rows = state.bookings.filter((b) =>
      isActive ? b.status === 'active' : b.status === 'cancelled');
    $('#tab-active').setAttribute('aria-pressed', String(isActive));
    $('#tab-history').setAttribute('aria-pressed', String(!isActive));
    $('#col-act').hidden = !isActive;
    $('#bookings-table').hidden = rows.length === 0;
    $('#bookings-state').hidden = rows.length > 0;
    $('#bookings-state').textContent = isActive
      ? 'Belum ada booking aktif. Pilih alat berstatus Tersedia di katalog untuk membuat reservasi.'
      : 'Belum ada booking dibatalkan.';
    $('#bookings-body').replaceChildren(...rows.map((b) => {
      const mine = b.username === state.user.username;
      const actions = h('td', { 'data-label': 'Aksi', hidden: !isActive });
      if (mine) actions.append(h('button', { class: 'btn quiet', type: 'button', onclick: () => openBooking(b) }, 'Ubah'));
      if (mine || admin) actions.append(h('button', { class: 'btn quiet', type: 'button', onclick: () => openConfirm(b) }, 'Batalkan'));
      return h('tr', {},
        h('td', { 'data-label': 'Alat' }, b.equipment),
        h('td', { 'data-label': 'Jadwal' }, schedule(b)),
        h('td', { 'data-label': 'Tujuan' }, b.purpose),
        admin ? h('td', { 'data-label': 'Pengguna' }, b.username) : '',
        actions);
    }));
  }

  async function loadAll() {
    showAlert('');
    $('#ringkasan').setAttribute('aria-busy', 'true');
    if (!state.equipments.length) $('#catalog-state').textContent = 'Memuat katalog alat...';
    if (!state.bookings.length) $('#bookings-state').textContent = 'Memuat booking...';
    try {
      const [eq, bk, st, ready] = await Promise.all([
        api('/api/equipments'),
        api('/api/bookings'),
        api('/api/stats'),
        api('/api/readyz').then(() => true, () => false),
      ]);
      state.equipments = listOf(eq);
      state.bookings = listOf(bk);
      renderCatalog();
      renderCalendar();
      renderBookings();
      renderStats(st, ready);
    } catch (err) {
      if (state.user) showAlert(`Data belum bisa dimuat: ${err.message}`);
      $('#catalog-state').textContent = 'Katalog belum bisa ditampilkan.';
      $('#bookings-state').textContent = 'Daftar booking belum bisa ditampilkan.';
    }
  }

  function openBooking(booking, equipmentId) {
    state.editing = booking;
    $('#booking-title').textContent = booking ? 'Ubah booking' : 'Reservasi alat';
    $('#booking-error').hidden = true;
    const current = booking ? booking.equipment_id : equipmentId;
    const options = state.equipments.filter((e) => e.status !== 'maintenance' || e.id === current);
    $('#f-equipment').replaceChildren(...options.map((e) =>
      h('option', { value: e.id, selected: e.id === current }, `${e.code} - ${e.name}`)));
    $('#f-date').value = (booking && dayOf(booking)) || state.day;
    $('#f-start').value = booking ? toInput(booking.start_time).slice(-5) : '';
    $('#f-end').value = booking ? toInput(booking.end_time).slice(-5) : '';
    $('#f-purpose').value = booking ? booking.purpose : '';
    $('#booking-dialog').showModal();
  }

  async function submitBooking(ev) {
    ev.preventDefault();
    const err = $('#booking-error');
    const payload = {
      equipment_id: Number($('#f-equipment').value),
      start: `${$('#f-date').value}T${$('#f-start').value}`,
      end: `${$('#f-date').value}T${$('#f-end').value}`,
      purpose: $('#f-purpose').value.trim(),
    };
    const problem = !$('#f-date').value || !$('#f-start').value || !$('#f-end').value || !payload.purpose
      ? 'Tanggal, waktu mulai, waktu selesai, dan tujuan wajib diisi.'
      : payload.end <= payload.start ? 'Waktu selesai harus setelah waktu mulai.' : '';
    if (problem) { err.textContent = problem; err.hidden = false; return; }
    err.hidden = true;
    const btn = $('#booking-submit');
    btn.disabled = true;
    try {
      if (state.editing) await api(`/api/bookings/${state.editing.id}`, 'PUT', payload);
      else await api('/api/bookings', 'POST', payload);
      $('#booking-dialog').close();
      toast(state.editing ? 'Booking diubah.' : 'Reservasi dibuat.');
      await loadAll();
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
    } finally {
      btn.disabled = false;
    }
  }

  function openView(e) {
    const body = $('#view-body');
    const slotList = e.slots || [];
    const detail = activeBookings().filter((x) => x.equipment_id === e.id);
    $('#view-title').textContent = e.code;
    const parts = [];
    if (e.status === 'maintenance') {
      parts.push(h('p', {}, `${e.name} sedang maintenance dan belum bisa dipesan.`));
    } else {
      parts.push(h('p', {}, `${e.name} punya ${slotList.length} jadwal aktif:`));
      parts.push(h('ul', { class: 'slots' }, slotList.map((s) => {
        const d = detail.find((x) => x.start_time === s.start_time);
        return h('li', {}, schedule(s), d ? ` | ${d.purpose}${isAdmin() ? ` | ${d.username}` : ''}` : '');
      })));
      parts.push(h('p', { class: 'muted' }, 'Pesan di jam lain selama tidak bertabrakan dengan jadwal di atas.'));
      parts.push(h('button', { class: 'btn primary', type: 'button', onclick: () => { $('#view-dialog').close(); openBooking(null, e.id); } }, `Reserve ${e.code}`));
    }
    body.replaceChildren(...parts);
    $('#view-dialog').showModal();
  }

  function openConfirm(b) {
    state.pendingDelete = b;
    $('#confirm-error').hidden = true;
    $('#confirm-text').textContent = `${b.equipment}, ${schedule(b)}. Alat akan kembali tersedia.`;
    $('#confirm-dialog').showModal();
  }

  async function confirmDelete() {
    const b = state.pendingDelete;
    const btn = $('#confirm-ok');
    btn.disabled = true;
    try {
      await api(`/api/bookings/${b.id}`, 'DELETE');
      $('#confirm-dialog').close();
      toast('Booking dibatalkan.');
      await loadAll();
    } catch (e) {
      $('#confirm-error').textContent = e.message;
      $('#confirm-error').hidden = false;
    } finally {
      btn.disabled = false;
    }
  }

  async function login(ev) {
    ev.preventDefault();
    const err = $('#login-error');
    err.hidden = true;
    const username = $('#username').value.trim();
    const password = $('#password').value;
    if (!username || !password) {
      err.textContent = 'Username dan kata sandi wajib diisi.';
      err.hidden = false;
      return;
    }
    try {
      const data = await api('/api/login', 'POST', { username, password });
      const u = pick.user(data) || {};
      state.user = { username: u.username || username, role: u.role || 'user', full_name: u.full_name || '' };
      sessionStorage.setItem('rb_user', JSON.stringify(state.user));
      $('#password').value = '';
      showView();
      await loadAll();
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
    }
  }

  async function logout() {
    try { await api('/api/logout', 'POST'); } catch (_) { /* sesi lokal tetap dihapus */ }
    endSession();
  }

  async function boot() {
    if (new URLSearchParams(location.search).has('mock')) {
      await new Promise((ok) => {
        const s = h('script', { src: '/static/mock-api.js' });
        s.onload = ok;
        document.head.append(s);
      });
      $('#mock-banner').hidden = false;
    }
    document.querySelectorAll('[data-close]').forEach((b) =>
      b.addEventListener('click', () => b.closest('dialog').close()));
    $('#login-form').addEventListener('submit', login);
    $('#booking-form').addEventListener('submit', submitBooking);
    $('#confirm-ok').addEventListener('click', confirmDelete);
    $('#logout').addEventListener('click', logout);
    $('#alert-retry').addEventListener('click', loadAll);
    $('#cal-prev').addEventListener('click', () => { state.month = new Date(state.month.getFullYear(), state.month.getMonth() - 1, 1); renderCalendar(); });
    $('#cal-next').addEventListener('click', () => { state.month = new Date(state.month.getFullYear(), state.month.getMonth() + 1, 1); renderCalendar(); });
    $('#tab-active').addEventListener('click', () => { state.tab = 'active'; renderBookings(); });
    $('#tab-history').addEventListener('click', () => { state.tab = 'cancelled'; renderBookings(); });

    renderCalendar();
    api('/api/health').catch(() => {});
    try { state.user = JSON.parse(sessionStorage.getItem('rb_user')); } catch (_) { state.user = null; }
    showView();
    if (state.user) loadAll();
  }

  boot();
})();
