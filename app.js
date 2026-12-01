// ====================================================================
// CORE API BRIDGE
// ====================================================================

async function requestAPI(action, payload = {}) {
    try {
        const response = await fetch(API_URL, {
            method: "POST", mode: "cors", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ action: action, payload: payload })
        });
        let result = await response.json();
        if (result && result.msg && result.msg.includes('Sesi tidak valid')) {
            showInlineNotif('error', 'Sesi Anda kadaluarsa. Silakan login ulang.');
            setTimeout(prosesLogout, 2000);
        }
        return result;
    } catch(err) {
        console.error("API Error: ", err); return { status: false, msg: err.message };
    }
}

// ====================================================================
// FUNGSI REQUEST DENGAN TOKEN OTOMATIS
// ====================================================================
async function requestAPIWithAuth(action, payload = {}) {
    if (action === 'prosesLogin') {
        return await requestAPI(action, payload);
    }
    let token = state.token || '';
    let user = state.user || '';
    if (!token) {
        let sesi = localStorage.getItem('sanstech_session');
        if (sesi) {
            try {
                let parsed = JSON.parse(sesi);
                token = parsed.token || '';
                user = parsed.user || '';
            } catch(e) {}
        }
    }
    if (!token || !user) {
        showInlineNotif('error', 'Sesi tidak valid. Silakan login ulang.');
        return { status: false, msg: 'Sesi tidak valid' };
    }
    payload.token = token;
    payload.user = user;
    return await requestAPI(action, payload);
}

// ====================================================================
// STATE GLOBAL
// ====================================================================
let state = { 
    user: "", 
    role: "", 
    cabang: "Pusat", 
    token: "",
    activeMenu: "dashboard", 
    data: { 
        produk: [], 
        pelanggan: [], 
        supplier: [], 
        penjualan: [], 
        penjualan_detail: [], 
        pembelian: [],
        pembelian_detail: [],
        stok: [], 
        keuangan: [], 
        akun: [] 
    }, 
    keranjangPOS: [], 
    keranjangPO: [], 
    keranjangTransfer: [],
    metodeBayar: "Tunai", 
    isSO: false, 
    posTemp: {},
    syncInterval: null
};
let chartDash = null; let chartLaporan = null; let lastInvoice = ""; let lastTotal = 0; let kameraContext = 'pos'; let isSyncing = false; 

const formatRp = (angka) => {
    let num = Number(angka) || 0;
    return "Rp " + num.toLocaleString('id-ID', { 
        minimumFractionDigits: 0, 
        maximumFractionDigits: 2 
    });
};
function formatInputRibuan(input) { let val = input.value.replace(/[^0-9]/g, ''); input.value = val ? parseInt(val, 10).toLocaleString('id-ID') : ''; }
const parseAngka = (val) => parseFloat(String(val).replace(/[^0-9]/g, '')) || 0;

function pastikanDataAman(rawData) {
    let aman = rawData || {};
    ['produk','pelanggan','supplier','penjualan','penjualan_detail','pembelian','pembelian_detail','stok','keuangan','akun'].forEach(k => { 
        if(!aman[k] || !Array.isArray(aman[k])) aman[k] = []; 
    });
    return aman;
}

const escapeHtml = (str) => String(str === null || str === undefined ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const escapeJsStr = (str) => String(str === null || str === undefined ? '' : str)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '&quot;')
    .replace(/\r?\n/g, ' ');

function parseTanggalLokal(waktuStr) {
    let raw = String(waktuStr || '').trim().substring(0, 10);
    if (!raw) return new Date(0);
    if (raw.includes('/')) {
        let p = raw.split('/');
        if (p[0].length === 4) return new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10), 12, 0, 0);
        return new Date(parseInt(p[2], 10), parseInt(p[1], 10) - 1, parseInt(p[0], 10), 12, 0, 0);
    }
    let p = raw.split('-');
    if (p.length === 3) {
        if (p[0].length === 4) return new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10), 12, 0, 0);
        return new Date(parseInt(p[2], 10), parseInt(p[1], 10) - 1, parseInt(p[0], 10), 12, 0, 0);
    }
    let d = new Date(raw);
    return isNaN(d.getTime()) ? new Date(0) : d;
}

function getNamaPelanggan(idOrName) {
    if (!idOrName || idOrName === 'UMUM') return 'UMUM';
    let plg = (state.data && state.data.pelanggan) ? state.data.pelanggan.find(p => String(p.ID_Pelanggan) === String(idOrName)) : null;
    return plg ? `${plg.Nama_Pelanggan} (${plg.ID_Pelanggan})` : String(idOrName);
}

function getRoleNorm(r) {
    return String(r !== undefined ? r : (state.role || '')).toUpperCase().replace(/\s+/g, '');
}
function isSuperAdmin() {
    return getRoleNorm() === 'SUPERADMIN';
}
function isAdminOrAbove() {
    let r = getRoleNorm();
    return r === 'SUPERADMIN' || r === 'ADMIN';
}
async function sha256Hex(text) {
    const data = new TextEncoder().encode(String(text));
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function getAkunAktif() {
    if (!state.data || !Array.isArray(state.data.akun) || !state.user) return null;
    let uLow = String(state.user).trim().toLowerCase();
    return state.data.akun.find(a => String(a.Username || '').trim().toLowerCase() === uLow) || null;
}

function canViewAllStock() {
    if (isSuperAdmin()) return true;
    let cabNorm = String(state.cabang || '').toUpperCase().trim();
    if (cabNorm === 'SEMUA' || cabNorm === 'ALL' || cabNorm === 'ALL GUDANG') return true;
    let usrNorm = String(state.user || '').toUpperCase().trim();
    if (usrNorm === 'RIZKY' || usrNorm === 'ANDY') return true;
    let myAkun = getAkunAktif();
    if (myAkun) {
        let akCab = String(myAkun.Cabang || '').toUpperCase().trim();
        if (akCab === 'SEMUA' || akCab === 'ALL' || akCab === 'ALL GUDANG') return true;
        if (myAkun.Akses_Menu) {
            let akses = String(myAkun.Akses_Menu).toLowerCase().split(',').map(s => s.trim());
            if (akses.includes('all_gudang') || akses.includes('stok_all')) return true;
        }
    }
    return false;
}

function isMenuAllowed(menuId) {
    if (isSuperAdmin()) return true;
    if (menuId === 'akun') return true;
    let myAkun = getAkunAktif();
    let akses = (myAkun && myAkun.Akses_Menu) ? String(myAkun.Akses_Menu).split(',').map(s => s.trim()).filter(Boolean) : null;
    if (akses && akses.length > 0) {
        return akses.includes(menuId);
    }
    const adminOnlyMenus = ['pembelian', 'pelanggan', 'supplier', 'laporan', 'keuangan', 'datamaster', 'pengaturan'];
    if (!isAdminOrAbove() && adminOnlyMenus.includes(menuId)) return false;
    return true;
}

function getDefaultAllowedMenu() {
    const order = ['dashboard', 'stok', 'produk', 'penjualan', 'pos', 'akun'];
    for (let m of order) {
        if (isMenuAllowed(m)) return m;
    }
    return 'akun';
}

function updateNavSectionHeaders(navEl) {
    if (!navEl) return;
    let children = Array.from(navEl.children);
    for (let i = 0; i < children.length; i++) {
        let el = children[i];
        if (!el.classList.contains('nav-section-label')) continue;
        let hasVisible = false;
        for (let j = i + 1; j < children.length; j++) {
            let nxt = children[j];
            if (nxt.classList.contains('nav-section-label')) break;
            if (nxt.classList.contains('menu-sidebar') && nxt.style.display !== 'none') {
                hasVisible = true;
                break;
            }
        }
        el.style.display = hasVisible ? '' : 'none';
    }
}

function applyRoleVisibility() {
    let adminLevel = isAdminOrAbove();
    let isAllStock = canViewAllStock();

    document.querySelectorAll('#main-content-area .admin-only').forEach(el => {
        el.style.display = adminLevel ? '' : 'none';
    });

    document.querySelectorAll('#main-content-area .superadmin-only').forEach(el => {
        el.style.display = isSuperAdmin() ? '' : 'none';
    });

    document.querySelectorAll('.menu-sidebar').forEach(el => {
        let onclk = el.getAttribute('onclick') || '';
        let mMatch = onclk.match(/navigasi\('([^']+)'\)/);
        if (mMatch) {
            let mId = mMatch[1];
            el.style.display = isMenuAllowed(mId) ? 'flex' : 'none';
        }
    });

    updateNavSectionHeaders(document.getElementById('desktop-nav'));
    updateNavSectionHeaders(document.getElementById('mobile-menu-container'));

    document.querySelectorAll('.mobile-dock-item').forEach(el => {
        let onclk = el.getAttribute('onclick') || '';
        let mMatch = onclk.match(/navigasi\('([^']+)'\)/);
        if (mMatch) {
            let mId = mMatch[1];
            let allowed = isMenuAllowed(mId);
            el.style.display = allowed ? '' : 'none';
            if (mId === state.activeMenu) el.classList.add('active-dock');
            else el.classList.remove('active-dock');
        }
    });

    let cabTextEl = document.getElementById('ui-cabang-text');
    if (cabTextEl) {
        cabTextEl.innerText = isAllStock && !isSuperAdmin() ? `ALL GUDANG` : (state.cabang || 'Pusat');
    }
}

function getItemsSummaryForInvoice(inv) {
    let det = (state.data && state.data.penjualan_detail)
        ? state.data.penjualan_detail.filter(d => String(d.ID_Invoice) === String(inv))
        : [];
    return det.map(d => {
        let prd = (state.data && state.data.produk)
            ? state.data.produk.find(p => String(p.ID_Produk) === String(d.ID_Produk))
            : null;
        return {
            id_produk: d.ID_Produk,
            nama: prd ? String(prd.Nama_Produk || d.ID_Produk) : String(d.ID_Produk || '-'),
            barcode: (prd && prd.Barcode && prd.Barcode !== '-') ? String(prd.Barcode).trim() : '',
            warna: (prd && prd.Warna && prd.Warna !== '-') ? String(prd.Warna).trim() : '',
            kategori: prd ? String(prd.Kategori || '') : '',
            qty: parseFloat(d.Qty || 0),
            harga: parseFloat(d.Harga_Satuan || 0),
            total: parseFloat(d.Total_Harga || 0)
        };
    });
}

function getRiwayatSuratJalanLokal() {
    try {
        let raw = localStorage.getItem('sanstech_riwayat_sj');
        let arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr : [];
    } catch (e) {
        return [];
    }
}

function simpanRiwayatSuratJalanLokal(sjObj) {
    if (!sjObj) return;
    let list = getRiwayatSuratJalanLokal();
    list.unshift(sjObj);
    if (list.length > 30) list = list.slice(0, 30);
    try {
        localStorage.setItem('sanstech_riwayat_sj', JSON.stringify(list));
    } catch (e) {}
}

// ====================================================================
// PWA UPDATE CHECK & AUTO CACHE CLEAR
// ====================================================================
let updateNotified = false; // Peredam agar popup tidak muncul berkali-kali
function tampilkanModalUpdatePWA() {
    if (updateNotified) return;
    updateNotified = true;
    let mod = document.getElementById('modal-update-pwa');
    if (mod) {
        mod.classList.replace('hidden', 'flex');
        setTimeout(() => {
            mod.classList.remove('opacity-0');
            let box = mod.querySelector('.transform');
            if (box) box.classList.remove('scale-95');
        }, 50);
    }
}

function cekUpdatePWA() {
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
            .then(registration => {
                // Paksa cek versi terbaru ke server setiap kali aplikasi dibuka
                registration.update().catch(() => {});

                // Jika sudah ada SW baru yang waiting dari sesi sebelumnya, langsung tampilkan
                if (registration.waiting && navigator.serviceWorker.controller) {
                    tampilkanModalUpdatePWA();
                }

                registration.addEventListener('updatefound', () => {
                    const newWorker = registration.installing;
                    if (!newWorker) return;
                    newWorker.addEventListener('statechange', () => {
                        if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                            tampilkanModalUpdatePWA();
                        }
                    });
                });

                // Cek update otomatis saat aplikasi kembali dibuka / difokuskan
                document.addEventListener('visibilitychange', () => {
                    if (!document.hidden) {
                        registration.update().catch(() => {});
                        if (registration.waiting && navigator.serviceWorker.controller) {
                            tampilkanModalUpdatePWA();
                        }
                    }
                });
            })
            .catch(err => console.log('SW registration failed: ', err));
    }
}

function applyUpdate() {
    let btn = document.getElementById('btn-eksekusi-update');
    if(btn) {
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin text-xl"></i> MEMPERBARUI SISTEM...';
        btn.disabled = true;
    }
    
    const clearAndReload = () => {
        if ('caches' in window) {
            caches.keys().then(function(names) {
                return Promise.all(names.map(name => caches.delete(name)));
            }).finally(() => {
                window.location.reload();
            });
        } else {
            window.location.reload();
        }
    };

    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.getRegistration().then(registration => {
            if (registration && registration.waiting) {
                const waitingWorker = registration.waiting;
                let reloaded = false;
                const safeReload = () => {
                    if (reloaded) return;
                    reloaded = true;
                    clearAndReload();
                };
                waitingWorker.addEventListener('statechange', (e) => {
                    if (e.target && e.target.state === 'activated') {
                        safeReload();
                    }
                });
                waitingWorker.postMessage({ type: 'SKIP_WAITING' });
                setTimeout(safeReload, 1200);
            } else {
                clearAndReload();
            }
        }).catch(() => clearAndReload());
    } else {
        clearAndReload();
    }
}

if ('serviceWorker' in navigator) {
    let refreshingSW = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (refreshingSW) return;
        refreshingSW = true;
        window.location.reload();
    });
}

window.onload = function() {
    state.data = pastikanDataAman({});
    muatPengaturanLokal();
    cekUpdatePWA();
    let sesi = localStorage.getItem('sanstech_session');
    if(sesi) {
        try {
            let parsed = JSON.parse(sesi); 
            state.user = parsed.user; 
            state.role = parsed.role; 
            state.cabang = parsed.cabang || "Pusat";
            state.token = parsed.token || '';
            let lastMenu = localStorage.getItem('sanstech_active_menu'); 
            if(lastMenu) state.activeMenu = lastMenu;
            bukaAppScreen(); 
        } catch(e) { document.getElementById('login-screen').classList.replace('hidden', 'flex'); }
    } else { document.getElementById('login-screen').classList.replace('hidden', 'flex'); }
};

function showInlineNotif(tipe, pesan) {
    let el = document.getElementById('inline-global-notif'); let icon = document.getElementById('ign-icon');
    el.className = `mx-6 mt-4 p-3 rounded-xl text-sm font-bold flex items-center justify-between shadow-sm animate-bounce ${tipe === 'success' ? 'bg-emerald-50 text-emerald-600 border border-emerald-200' : (tipe === 'info' ? 'bg-blue-50 text-blue-600 border border-blue-200' : 'bg-red-50 text-red-600 border border-red-200')}`;
    icon.className = tipe === 'success' ? "fa-solid fa-circle-check" : (tipe === 'info' ? "fa-solid fa-circle-info" : "fa-solid fa-triangle-exclamation");
    document.getElementById('ign-text').innerText = pesan; 
    setTimeout(() => { el.classList.add('hidden'); el.classList.remove('animate-bounce'); }, 4000);
}

function bukaModalConfirm(judul, pesan, tipeIcon, callbackYa) {
    document.getElementById('modal-title').innerText = judul; document.getElementById('modal-desc').innerText = pesan;
    let icon = document.getElementById('modal-icon'); 
    icon.innerHTML = tipeIcon === 'hapus' ? '<i class="fa-solid fa-trash-can"></i>' : (tipeIcon==='logout' ? '<i class="fa-solid fa-power-off"></i>' : (tipeIcon==='po' ? '<i class="fa-solid fa-file-invoice"></i>' : '<i class="fa-solid fa-rotate-left"></i>'));
    icon.className = `text-4xl mb-4 ${tipeIcon === 'hapus' || tipeIcon === 'logout' ? 'text-red-500' : (tipeIcon === 'po' ? 'text-emerald-500' : 'text-orange-500')}`;
    let btnConfirm = document.getElementById('modal-btn-confirm'); 
    btnConfirm.className = `w-1/2 px-5 py-2.5 rounded-xl font-bold text-white shadow-md transition ${tipeIcon === 'hapus' || tipeIcon === 'logout' ? 'bg-red-600 hover:bg-red-700' : (tipeIcon === 'po' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-orange-500 hover:bg-orange-600')}`;
    btnConfirm.onclick = function() { callbackYa(); tutupModal(); }; 
    document.getElementById('custom-modal').classList.replace('hidden','flex');
}
function tutupModal() { document.getElementById('custom-modal').classList.replace('flex','hidden'); }

// ====================================================================
// PWA & BLUETOOTH
// ====================================================================
let deferredPrompt;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; document.getElementById('btn-install-app').classList.remove('hidden'); });
document.getElementById('btn-install-app').addEventListener('click', async () => { if (deferredPrompt) { deferredPrompt.prompt(); const { outcome } = await deferredPrompt.userChoice; if (outcome === 'accepted') document.getElementById('btn-install-app').classList.add('hidden'); deferredPrompt = null; } });

let btDevice = null; let btCharacteristic = null;
async function connectBluetoothNative() {
    if (!navigator.bluetooth) return showInlineNotif('error', 'Browser HP ini tidak mendukung Web Bluetooth API.');
    try {
        btDevice = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: ['000018f0-0000-1000-8000-00805f9b34fb', 'e7810a71-73ae-499d-8c15-faa9aef0c3f2'] });
        btDevice.addEventListener('gattserverdisconnected', function() { btCharacteristic = null; let btn = document.getElementById('btn-bt-connect'); if(btn) { btn.classList.replace('bg-emerald-500', 'bg-red-500'); btn.classList.replace('hover:bg-emerald-600', 'hover:bg-red-600'); } document.getElementById('bt-status-text').innerText = "BT TERPUTUS"; showInlineNotif('error', 'Bluetooth terputus!'); });
        const server = await btDevice.gatt.connect();
        const service = await server.getPrimaryService('000018f0-0000-1000-8000-00805f9b34fb').catch(() => null) || await server.getPrimaryService('e7810a71-73ae-499d-8c15-faa9aef0c3f2');
        btCharacteristic = await service.getCharacteristic('00002af1-0000-1000-8000-00805f9b34fb').catch(() => null) || await service.getCharacteristics().then(chars => chars[0]);
        let btn = document.getElementById('btn-bt-connect'); if(btn) { btn.classList.replace('bg-indigo-500', 'bg-emerald-500'); btn.classList.replace('bg-red-500', 'bg-emerald-500'); btn.classList.replace('hover:bg-indigo-600', 'hover:bg-emerald-600'); }
        document.getElementById('bt-status-text').innerText = "BT KONEK"; showInlineNotif('success', 'Printer terhubung: ' + btDevice.name);
    } catch(e) { showInlineNotif('error', 'Gagal terkoneksi: ' + e.message); }
}
async function cetakStrukBluetooth(teksNota, retry = 2) {
    if(!btCharacteristic) return false;
    let encoder = new TextEncoder(); 
    let data = encoder.encode(teksNota); 
    try {
        for(let i=0; i<data.length; i+=20) { 
            await btCharacteristic.writeValue(data.slice(i, i+20)); 
        }
        return true;
    } catch(e) {
        if (retry > 0) {
            await new Promise(r => setTimeout(r, 500));
            return cetakStrukBluetooth(teksNota, retry - 1);
        }
        return false;
    }
}

// ====================================================================
// KAMERA & DATA MASTER
// ====================================================================
function tambahMasterLokal(namaModul, idList) { 
    document.getElementById('modal-input-title').innerText = "Tambah " + namaModul; 
    document.getElementById('input-master-value').value = ""; 
    document.getElementById('input-master-target').value = idList; 
    document.getElementById('input-master-name').value = namaModul; 
    document.getElementById('modal-input-master').classList.replace('hidden','flex'); 
    setTimeout(() => document.getElementById('input-master-value').focus(), 100); 
}
async function simpanMasterLokal() { 
    let val = document.getElementById('input-master-value').value.trim(); 
    let idList = document.getElementById('input-master-target').value; 
    let namaModul = document.getElementById('input-master-name').value; 
    if(!val) return showInlineNotif('error', 'Input data tidak boleh kosong!'); 
    let savedArr = JSON.parse(localStorage.getItem('sanstech_' + idList) || "[]"); 
    if(!savedArr.includes(val)) { 
        savedArr.push(val); 
        let strData = JSON.stringify(savedArr);
        localStorage.setItem('sanstech_' + idList, strData); 
        showInlineNotif('info', 'Menyinkronkan ke Cloud Master...');
        let payload = {}; payload['sanstech_' + idList] = strData;
        let res = await requestAPIWithAuth('simpanPengaturan', payload); 
        if(res && res.status) {
            showInlineNotif('success', `${namaModul} '${val}' sukses dicatat di Cloud!`); 
            if(state.activeMenu === 'datamaster') renderModulAktif();
        } else { showInlineNotif('error', 'Gagal sinkron ke Cloud server!'); }
    } else { showInlineNotif('error', 'Data sudah ada dalam daftar!'); } 
    document.getElementById('modal-input-master').classList.replace('flex','hidden'); 
}
async function hapusMasterLokal(idList, itemValue, namaModul) {
    let savedArr = JSON.parse(localStorage.getItem('sanstech_' + idList) || "[]");
    let idx = savedArr.indexOf(itemValue);
    
    if(idx > -1) { 
        bukaModalConfirm("Hapus " + namaModul, `Yakin menghapus '${itemValue}'? Data yang terhapus akan hilang dari semua cabang.`, 'hapus', async function() {
            let deletedVal = savedArr.splice(idx, 1)[0];
            let strData = JSON.stringify(savedArr);
            localStorage.setItem('sanstech_' + idList, strData);
            showInlineNotif('info', 'Menghapus dari Cloud Master...');
            let payload = {}; payload['sanstech_' + idList] = strData;
            let res = await requestAPIWithAuth('simpanPengaturan', payload);
            if(res && res.status) {
                showInlineNotif('success', `Data '${deletedVal}' berhasil dihapus permanen!`);
                if(state.activeMenu === 'datamaster') renderModulAktif();
            } else { showInlineNotif('error', 'Gagal menghapus dari Cloud!'); }
        });
    }
}
function bukaKamera(context) { kameraContext = context; document.getElementById('kamera-input').click(); }
function prosesFotoBarcode(event) { 
    let file = event.target.files[0]; 
    if (!file) return; 
    showInlineNotif('info', 'Membaca barcode...'); 
    const html5QrCode = new Html5Qrcode("reader"); 
    html5QrCode.scanFile(file, true).then(decodedText => { 
        let cleanCode = String(decodedText || '').trim();
        if (kameraContext === 'pos') { 
            let roleNorm = String(state.role).toUpperCase().replace(/\s+/g, '');
            let myCab = String(state.cabang || 'Pusat').toUpperCase().trim();
            let allowAllPos = roleNorm === 'SUPERADMIN' || myCab === 'SEMUA' || myCab === 'ALL' || myCab === 'ALL GUDANG';
            let prdList = (state.data.produk || []).filter(p => (String(p.Barcode) === cleanCode || String(p.ID_Produk) === cleanCode) && (allowAllPos || String(p.Cabang || 'Pusat').toUpperCase().trim() === myCab)); 
            let prd = prdList.find(p => parseFloat(p.Stok_Saat_Ini) > 0) || prdList[0];
            if(prd) { 
                eksekusiTambahKeranjang(prd); 
            } else { 
                showInlineNotif('error', 'Barcode tidak terdaftar di cabang ini!'); 
            } 
        } else if (kameraContext === 'produk') { 
            let bcEl = document.getElementById('prd-bc');
            if (bcEl) {
                bcEl.value = bcEl.value.trim() ? (bcEl.value.trim() + '\n' + cleanCode) : cleanCode;
            }
            showInlineNotif('success', 'Barcode disalin!'); 
        } else if (kameraContext === 'lacak') { 
            document.getElementById('input-lacak-imei').value = cleanCode; lacakImeiBarang(); 
        } else if (kameraContext === 'tf') { 
            // --- UPDATE UNTUK KAMERA TRANSFER CABANG MULTI-BARANG / MULTI-IMEI ---
            tambahProdukTransferByKode(cleanCode, true);
        } 
        event.target.value = ''; 
    }).catch(err => { 
        showInlineNotif('error', 'Gagal membaca Barcode!'); event.target.value = ''; 
    }); 
}
// ====================================================================
// FUNGSI UTAMA (LOGIN, SYNC, NAV)
// ====================================================================
async function eksekusiLogin() {
    let u = document.getElementById('in-user').value; let p = document.getElementById('in-pass').value; let errMsg = document.getElementById('login-error-msg');
    if(!u || !p) { errMsg.innerText = "Username dan Password wajib diisi!"; errMsg.classList.remove('hidden'); return; }
    
    let loader = document.getElementById('login-loader'); loader.classList.replace('hidden','flex'); errMsg.classList.add('hidden');
    let res = await requestAPI('prosesLogin', {user: u, pass: p});
    loader.classList.replace('flex','hidden');
    
    if(res && res.status) { 
        localStorage.setItem('sanstech_session', JSON.stringify({
            user: res.user, 
            role: res.role, 
            cabang: res.cabang,
            token: res.token
        })); 
        state.user = res.user; 
        state.role = res.role; 
        state.cabang = res.cabang || "Pusat"; 
        state.token = res.token;
        if(res.data) { state.data = pastikanDataAman(res.data); } 
        bukaAppScreen(); 
        showInlineNotif('info', 'Menyinkronkan data terbaru dari Cloud...');
    } else { 
        errMsg.innerText = res ? res.msg : "Terjadi kesalahan Server API."; errMsg.classList.remove('hidden'); 
    }
}
async function syncDataLiveBackground(isSilent = false) { 
    if (isSyncing) return; 
    isSyncing = true;
    
    let loader = document.getElementById('global-loader');
    if (loader && !isSilent) {
        let pList = loader.querySelectorAll('p');
        if (pList[0]) pList[0].innerText = "SINKRONISASI...";
        if (pList[1]) pList[1].innerText = "Menyimpan & Menarik Data Terbaru";
        loader.classList.replace('hidden', 'flex');
    }
    
    let el = document.getElementById('sync-status'); 
    if(el) el.innerHTML = '<i class="fa-solid fa-rotate fa-spin text-blue-500"></i> Syncing...'; 
    
    try {
        let resSetting = await requestAPIWithAuth('tarikPengaturan', {});
        if(resSetting && resSetting.status && resSetting.data) {
            for(let key in resSetting.data) { localStorage.setItem(key, resSetting.data[key]); }
            muatPengaturanLokal();
        }

        let isAllStockReq = canViewAllStock();
        let reqRole = isAllStockReq ? 'SUPERADMIN' : state.role;
        let reqCabang = isAllStockReq ? 'SEMUA' : state.cabang;

        let res = await requestAPIWithAuth('tarikDataLiveSystem', {role: reqRole, cabang: reqCabang, _t: new Date().getTime()});
        let cekData = (res && res.data) ? res.data : res;
        if(res && !res.msg && cekData && (cekData.produk || cekData.penjualan || cekData.pelanggan || cekData.stok)) { 
            let cleanData = pastikanDataAman(cekData); 
            // Set akun lebih awal agar canViewAllStock() bisa membaca Akses_Menu terbaru dari Cloud
            state.data.akun = cleanData.akun;

            let roleNorm = String(state.role).toUpperCase().replace(/\s+/g, '');
            let myCab = String(state.cabang).toUpperCase().trim();
            let allowAllStock = canViewAllStock();

            if (roleNorm !== 'SUPERADMIN') {
                let sFilter = (arr) => arr.filter(item => String(item.Cabang || 'Pusat').toUpperCase().trim() === myCab);
                if (!allowAllStock) {
                    cleanData.produk = sFilter(cleanData.produk);
                    cleanData.stok = sFilter(cleanData.stok);
                }

                if (myCab !== 'SEMUA' && myCab !== 'ALL' && myCab !== 'ALL GUDANG') {
                    cleanData.penjualan = sFilter(cleanData.penjualan);

                    // Smart Sync untuk Penjualan Detail & Keuangan yang kolom Cabang-nya kosong dari backend
                    let validInvSet = new Set(cleanData.penjualan.map(p => String(p.ID_Invoice)));
                    let validPoSet = new Set((cleanData.pembelian || []).filter(p => String(p.Cabang || 'Pusat').toUpperCase().trim() === myCab).map(p => String(p.ID_PO)));

                    cleanData.penjualan_detail = cleanData.penjualan_detail.filter(d => {
                        let dCab = String(d.Cabang || '').toUpperCase().trim();
                        if (dCab && dCab !== '-') return dCab === myCab;
                        return validInvSet.has(String(d.ID_Invoice));
                    });

                    cleanData.keuangan = cleanData.keuangan.filter(k => {
                        let kCab = String(k.Cabang || '').toUpperCase().trim();
                        if (kCab && kCab !== '-') return kCab === myCab;
                        if (k.ID_Transaksi && (validInvSet.has(String(k.ID_Transaksi)) || validPoSet.has(String(k.ID_Transaksi)))) return true;
                        return myCab === 'PUSAT';
                    });
                }
            }
            
            state.data = cleanData;
            if(el) el.innerHTML = '<i class="fa-solid fa-cloud text-emerald-500"></i> <span class="hidden sm:inline">Live Sync</span>'; 
            
            // Sinkronkan sisa stok di keranjangTransfer jika ada item yang berubah stoknya
            if (state.keranjangTransfer && state.keranjangTransfer.length > 0) {
                state.keranjangTransfer = state.keranjangTransfer.filter(item => {
                    let latestPrd = state.data.produk.find(p => String(p.ID_Produk) === String(item.id_produk));
                    if (!latestPrd || parseFloat(latestPrd.Stok_Saat_Ini) <= 0) return false;
                    item.stok_tersedia = parseFloat(latestPrd.Stok_Saat_Ini);
                    if (item.qty > item.stok_tersedia) item.qty = item.stok_tersedia;
                    return true;
                });
            }

            // ANTI-LAG SYSTEM: Jangan re-render UI kalau user sedang sibuk buka form / opname
            switch(state.activeMenu) {
                case 'dashboard': document.getElementById('main-content-area').innerHTML = viewDashboard(); renderChartDasbor(); break;
                case 'pos': if(document.getElementById('modal-cari-pos') && !document.getElementById('modal-cari-pos').classList.contains('hidden')) { renderListCariPOS(); } break;
                case 'penjualan': filterRiwayat(); renderTabelSO(); break;
                case 'produk': 
                    let formPrd = document.getElementById('form-wrap-produk');
                    if(!formPrd || formPrd.classList.contains('hidden')) { filterProdukUI(); }
                    break;
                case 'pelanggan': filterPelangganUI(); break;
                case 'supplier': filterSupplierUI(); break;
                case 'pembelian': renderRiwayatPO(); break;
                case 'laporan': renderChartLaporan(); break;
                case 'keuangan': filterKeuanganUI(); break;
                case 'akun': document.getElementById('main-content-area').innerHTML = viewAkun(); break;
                case 'stok':
                    let isOpname = document.getElementById('stok-opname') && !document.getElementById('stok-opname').classList.contains('hidden');
                    let isTransfer = document.getElementById('stok-transfer') && !document.getElementById('stok-transfer').classList.contains('hidden');
                    let isLacak = document.getElementById('stok-lacak') && !document.getElementById('stok-lacak').classList.contains('hidden');
                    if (!isOpname && !isTransfer && !isLacak) { filterStokUI(); }
                    if (isTransfer) {
                        renderKeranjangTransfer();
                        renderRiwayatSuratJalan();
                        let dropTf = document.getElementById('tf-prd-dropdown');
                        if (dropTf && !dropTf.classList.contains('hidden')) filterListTf();
                    }
                    break;
            }
            applyRoleVisibility();
            
        } else { 
            if(el) el.innerHTML = '<i class="fa-solid fa-triangle-exclamation text-red-500"></i> <span class="hidden sm:inline">Gagal Sync</span>'; 
            if(res && res.msg && !res.msg.includes('Sesi tidak valid')) showInlineNotif('error', res.msg);
        }
    } finally {
        isSyncing = false; 
        if (loader && !isSilent) loader.classList.replace('flex', 'hidden');
    }
}

function prosesLogout() { 
    if (state.syncInterval) {
        clearInterval(state.syncInterval);
        state.syncInterval = null;
    }
    localStorage.removeItem('sanstech_session'); 
    localStorage.removeItem('sanstech_active_menu'); 
    state.data = pastikanDataAman({}); 
    state.keranjangPOS = [];
    state.keranjangPO = [];
    state.keranjangTransfer = [];
    state.user = '';
    state.role = '';
    state.cabang = 'Pusat';
    state.token = '';
    window.lastTransferReceipt = null;
    document.getElementById('app-screen').classList.replace('flex', 'hidden'); 
    document.getElementById('login-screen').classList.replace('hidden', 'flex'); 
    document.getElementById('in-user').value = ""; 
    document.getElementById('in-pass').value = ""; 
}

function navigasi(menuId, subTab) { 
    if (!isMenuAllowed(menuId)) {
        showInlineNotif('error', 'Akses ditolak! Akun Anda tidak memiliki izin untuk membuka menu tersebut.');
        menuId = getDefaultAllowedMenu();
        subTab = null;
    }
    state.activeMenu = menuId; localStorage.setItem('sanstech_active_menu', menuId); 
    const menuTitles = { dashboard: "Dashboard", pos: "Sistem Kasir", penjualan: "Penjualan / SO", produk: "Produk Master", stok: "Kelola Stok", pelanggan: "Pelanggan", supplier: "Supplier", pembelian: "Pembelian (PO)", laporan: "Laporan & Analisis", keuangan: "Keuangan", datamaster: "Data Master", pengaturan: "Pengaturan", akun: "Profil Akun" };
    document.getElementById('ui-title').innerText = menuTitles[menuId] || "Aplikasi"; document.getElementById('inline-global-notif').classList.add('hidden'); document.querySelectorAll('.menu-sidebar').forEach(el => el.classList.remove('active')); 
    let actEl = document.querySelector(`#desktop-nav .menu-sidebar[onclick*="navigasi('${menuId}')"]`); if(actEl) actEl.classList.add('active'); 
    let actElMob = document.querySelector(`#mobile-menu-container .menu-sidebar[onclick*="navigasi('${menuId}')"]`); if(actElMob) actElMob.classList.add('active'); 
    renderModulAktif(subTab); 
}

function renderModulAktif(subTab) {
    let area = document.getElementById('main-content-area'); area.innerHTML = ""; 
    try {
        if (!isMenuAllowed(state.activeMenu)) {
            state.activeMenu = getDefaultAllowedMenu();
            localStorage.setItem('sanstech_active_menu', state.activeMenu);
        }
        switch(state.activeMenu) { 
            case 'dashboard': area.innerHTML = viewDashboard(); renderChartDasbor(); break; 
            case 'pos': area.innerHTML = viewPOS(); renderKeranjangPOS(); setPilihanPelanggan(); break; 
            case 'penjualan': area.innerHTML = viewPenjualan(); filterPenjualanUI(); if(subTab === 'so') gantiTabPenjualan('so'); break; 
            case 'produk': area.innerHTML = viewProduk(); filterProdukUI(); break; 
            case 'stok': 
                area.innerHTML = viewStok(); filterStokUI(); renderKeranjangTransfer(); renderRiwayatSuratJalan(); 
                if (subTab) {
                    let tabEl = document.querySelector(`#main-content-area .tab-custom[onclick*="switchStokTab('${subTab}'"]`);
                    if (tabEl) switchStokTab(subTab, tabEl);
                }
                break; 
            case 'pelanggan': area.innerHTML = viewPelanggan(); filterPelangganUI(); break; 
            case 'supplier': area.innerHTML = viewSupplier(); filterSupplierUI(); break; 
            case 'pembelian': area.innerHTML = viewPembelian(); renderKeranjangPO(); break; 
            case 'laporan': area.innerHTML = viewLaporan(); renderChartLaporan(); break; 
            case 'keuangan': area.innerHTML = viewKeuangan(); filterKeuanganUI(); break; 
            case 'datamaster': area.innerHTML = viewDataMaster(); break; 
            case 'pengaturan': area.innerHTML = viewPengaturan(); muatPengaturanLokal(); break; 
            case 'akun': area.innerHTML = viewAkun(); break; 
        }
        
        applyRoleVisibility();

    } catch(err) { 
        console.error("Render View Error:", err); 
        area.innerHTML = `<div class="p-10 text-center"><i class="fa-solid fa-triangle-exclamation text-5xl text-red-500 mb-4"></i><p class="font-bold text-slate-600">Gagal memuat tampilan.</p><p class="text-xs text-slate-400 mt-2">${err.message}</p></div>`; 
    }
}

function bukaAppScreen() { 
    document.getElementById('login-screen').classList.replace('flex', 'hidden'); 
    document.getElementById('app-screen').classList.replace('hidden', 'flex'); 
    document.getElementById('ui-user').innerText = state.user; 
    document.getElementById('ui-role').innerText = state.role + " • " + state.cabang; 
    let cabTextEl = document.getElementById('ui-cabang-text');
    if (cabTextEl) cabTextEl.innerText = state.cabang || 'Pusat';
    let subEl = document.getElementById('ui-header-sub');
    if (subEl) {
        let tglStr = new Date().toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
        subEl.innerText = tglStr;
    }
    navigasi(state.activeMenu); 
    syncDataLiveBackground(); 
    if (state.syncInterval) clearInterval(state.syncInterval);
    state.syncInterval = setInterval(() => {
        if (!document.hidden && state.token) {
            syncDataLiveBackground(true);
        }
    }, 90000);
}

function toggleMobileMenu() {
    let mSidebar = document.getElementById('mobile-sidebar');
    if(mSidebar.classList.contains('hidden')) {
        mSidebar.classList.remove('hidden');
        mSidebar.style.display = 'flex';
        document.getElementById('mobile-menu-container').innerHTML = document.getElementById('desktop-nav').innerHTML;
        let items = document.getElementById('mobile-menu-container').querySelectorAll('.menu-sidebar');
        items.forEach(item => {
            let originalClick = item.getAttribute('onclick');
            if(originalClick && !originalClick.includes('toggleMobileMenu')) {
                item.setAttribute('onclick', `toggleMobileMenu(); ${originalClick}`);
            }
        });
        applyRoleVisibility();
    } else {
        mSidebar.classList.add('hidden');
        mSidebar.style.display = 'none';
    }
}

// ====================================================================
// VIEW & FUNGSI: DASHBOARD
// ====================================================================
function viewDashboard() { 
    let totalPlg = state.data.pelanggan ? state.data.pelanggan.length : 0; 
    let dNow = new Date(); 
    let tglIni = dNow.getFullYear() + "-" + String(dNow.getMonth() + 1).padStart(2, '0') + "-" + String(dNow.getDate()).padStart(2, '0'); 
    
    let jualHariIni = 0; let labaHariIni = 0; let itemTerjual = 0; let validInvMap = {};

    if(state.data.penjualan) { 
        state.data.penjualan.forEach(j => { 
            let dWkt = parseTanggalLokal(j.Waktu);
            let wkt = dWkt.getFullYear() + "-" + String(dWkt.getMonth() + 1).padStart(2, '0') + "-" + String(dWkt.getDate()).padStart(2, '0');
            if(wkt === tglIni && j.Status !== 'RETUR' && j.Status !== 'SO/PESANAN' && j.Status !== 'PESANAN') { 
                let totAkhir = parseFloat(j.Total_Akhir || 0);
                let sub = parseFloat(j.Subtotal || totAkhir);
                let disk = parseFloat(j.Diskon || 0);
                jualHariIni += totAkhir; 
                validInvMap[j.ID_Invoice] = { netSales: sub - disk, hpp: 0, hasDetail: false };
            } 
        }); 
    } 
    
    let validInvIds = Object.keys(validInvMap);
    if(state.data.penjualan_detail && validInvIds.length > 0) {
        state.data.penjualan_detail.forEach(d => {
            if(validInvMap[d.ID_Invoice]) {
                let qty = parseFloat(d.Qty || 0);
                itemTerjual += qty;
                let prd = state.data.produk ? state.data.produk.find(p => String(p.ID_Produk) === String(d.ID_Produk)) : null;
                let hrgBeli = prd ? parseFloat(prd.Harga_Beli || 0) : 0;
                validInvMap[d.ID_Invoice].hpp += (hrgBeli * qty);
                validInvMap[d.ID_Invoice].hasDetail = true;
            }
        });
    }
    validInvIds.forEach(invId => {
        let info = validInvMap[invId];
        if (info.hasDetail) {
            labaHariIni += (info.netSales - info.hpp);
        } else {
            labaHariIni += (info.netSales * 0.15);
        }
    });

    let totalStokReady = (state.data.produk || []).reduce((acc, p) => acc + Math.max(0, parseFloat(p.Stok_Saat_Ini || 0)), 0);
    let totalTipeReady = (state.data.produk || []).filter(p => parseFloat(p.Stok_Saat_Ini || 0) > 0).length;
    let adminLevel = isAdminOrAbove();
    let tglDisplay = dNow.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    let badgeAkses = canViewAllStock()
        ? `<span class="inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-widest bg-amber-400/15 text-amber-300 border border-amber-400/30 px-3 py-1 rounded-full"><i class="fa-solid fa-earth-asia"></i> All Gudang Ready</span>`
        : `<span class="inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-widest bg-sky-400/15 text-sky-300 border border-sky-400/30 px-3 py-1 rounded-full"><i class="fa-solid fa-store"></i> ${escapeHtml(state.cabang)}</span>`;

    let heroBtns = '';
    if (isMenuAllowed('pos')) heroBtns += `<button onclick="navigasi('pos')" class="bg-gradient-to-r from-blue-500 to-indigo-600 hover:from-blue-600 hover:to-indigo-700 text-white font-extrabold text-xs px-5 py-3 rounded-2xl shadow-lg shadow-blue-600/30 transition transform hover:-translate-y-0.5 flex items-center gap-2"><i class="fa-solid fa-cash-register"></i> Buka POS Kasir</button>`;
    if (isMenuAllowed('penjualan')) heroBtns += `<button onclick="navigasi('penjualan')" class="bg-white/10 hover:bg-white/20 text-white border border-white/15 font-extrabold text-xs px-5 py-3 rounded-2xl backdrop-blur-md transition transform hover:-translate-y-0.5 flex items-center gap-2"><i class="fa-solid fa-magnifying-glass-chart text-emerald-300"></i> Tracking Penjualan</button>`;
    if (isMenuAllowed('stok')) heroBtns += `<button onclick="navigasi('stok')" class="bg-white/10 hover:bg-white/20 text-white border border-white/15 font-extrabold text-xs px-5 py-3 rounded-2xl backdrop-blur-md transition transform hover:-translate-y-0.5 flex items-center gap-2"><i class="fa-solid fa-cubes-stacked text-amber-300"></i> Cek Stok${canViewAllStock() ? ' All Gudang' : ''}</button>`;

    let quickCards = [];
    if (isMenuAllowed('pos')) quickCards.push(`<div onclick="navigasi('pos')" class="bg-gradient-to-br from-blue-600 to-indigo-700 text-white rounded-2xl p-4 flex flex-col items-center justify-center cursor-pointer hover:shadow-lg hover:-translate-y-0.5 transition shadow-md text-center"><i class="fa-solid fa-calculator text-2xl mb-2"></i><span class="text-xs font-extrabold">Buka Kasir</span></div>`);
    if (isMenuAllowed('produk')) quickCards.push(`<div onclick="navigasi('produk')" class="bg-gradient-to-br from-amber-500 to-orange-600 text-white rounded-2xl p-4 flex flex-col items-center justify-center cursor-pointer hover:shadow-lg hover:-translate-y-0.5 transition shadow-md text-center"><i class="fa-solid fa-box-open text-2xl mb-2"></i><span class="text-xs font-extrabold">${adminLevel ? 'Master Produk' : 'Cek Produk & Harga'}</span></div>`);
    if (isMenuAllowed('penjualan')) quickCards.push(`<div onclick="navigasi('penjualan')" class="bg-gradient-to-br from-emerald-500 to-teal-600 text-white rounded-2xl p-4 flex flex-col items-center justify-center cursor-pointer hover:shadow-lg hover:-translate-y-0.5 transition shadow-md text-center"><i class="fa-solid fa-receipt text-2xl mb-2"></i><span class="text-xs font-extrabold">Tracking Tipe</span></div>`);
    if (isMenuAllowed('stok')) quickCards.push(`<div onclick="navigasi('stok', 'transfer')" class="bg-gradient-to-br from-slate-800 to-slate-900 text-white rounded-2xl p-4 flex flex-col items-center justify-center cursor-pointer hover:shadow-lg hover:-translate-y-0.5 transition shadow-md text-center"><i class="fa-solid fa-truck-fast text-2xl mb-2 text-amber-400"></i><span class="text-xs font-extrabold">Surat Jalan</span></div>`);
    if (!isMenuAllowed('pos') && isMenuAllowed('stok')) quickCards.push(`<div onclick="navigasi('stok', 'lacak')" class="bg-gradient-to-br from-indigo-600 to-violet-700 text-white rounded-2xl p-4 flex flex-col items-center justify-center cursor-pointer hover:shadow-lg hover:-translate-y-0.5 transition shadow-md text-center"><i class="fa-solid fa-barcode text-2xl mb-2 text-sky-300"></i><span class="text-xs font-extrabold">Lacak IMEI</span></div>`);

    return `
    <!-- LUXURY EXECUTIVE HERO BANNER -->
    <div class="relative overflow-hidden rounded-3xl bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 text-white p-6 md:p-7 mb-6 shadow-xl border border-white/10">
        <div class="absolute -right-14 -top-14 w-64 h-64 rounded-full bg-blue-500/20 blur-3xl pointer-events-none"></div>
        <div class="absolute -left-10 -bottom-16 w-56 h-56 rounded-full bg-amber-400/15 blur-3xl pointer-events-none"></div>
        <div class="relative z-10 flex flex-col md:flex-row justify-between md:items-center gap-5">
            <div>
                <div class="flex flex-wrap items-center gap-2 mb-2.5">
                    ${badgeAkses}
                    <span class="text-[11px] text-slate-300/80 font-semibold"><i class="fa-regular fa-calendar mr-1 text-sky-400"></i>${tglDisplay}</span>
                </div>
                <h3 class="text-2xl md:text-3xl font-extrabold tracking-tight">Halo, <span class="text-transparent bg-clip-text bg-gradient-to-r from-sky-300 via-white to-amber-300 uppercase">${escapeHtml(state.user)}</span></h3>
                <p class="text-xs md:text-sm text-slate-300/85 mt-1 font-medium">Ringkasan performa penjualan, inventaris (${totalStokReady} unit aktif), dan kontrol cabang secara real-time.</p>
            </div>
            <div class="flex flex-wrap gap-2.5 shrink-0">${heroBtns}</div>
        </div>
    </div>

    <!-- KPI LUXURY BENTO CARDS -->
    <div class="grid grid-cols-1 sm:grid-cols-2 ${adminLevel ? 'lg:grid-cols-4' : 'lg:grid-cols-3'} gap-4 mb-6">
        <div class="bg-white rounded-2xl p-5 shadow-sm border border-slate-100 hover:-translate-y-1 hover:shadow-lg transition duration-200 flex items-center gap-4 relative overflow-hidden">
            <div class="absolute top-0 left-0 w-1 h-full bg-gradient-to-b from-blue-500 to-indigo-600"></div>
            <div class="w-12 h-12 rounded-2xl bg-gradient-to-br from-blue-500 to-indigo-600 text-white flex items-center justify-center text-xl shrink-0 shadow-lg shadow-blue-500/25"><i class="fa-solid fa-cart-shopping"></i></div>
            <div class="overflow-hidden"><p class="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider">Omset Hari Ini</p><p class="font-extrabold text-lg md:text-xl text-slate-900 font-mono truncate mt-0.5">${formatRp(jualHariIni)}</p></div>
        </div>
        <div class="bg-white rounded-2xl p-5 shadow-sm border border-slate-100 hover:-translate-y-1 hover:shadow-lg transition duration-200 flex items-center gap-4 relative overflow-hidden">
            <div class="absolute top-0 left-0 w-1 h-full bg-gradient-to-b from-emerald-500 to-teal-600"></div>
            <div class="w-12 h-12 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white flex items-center justify-center text-xl shrink-0 shadow-lg shadow-emerald-500/25"><i class="fa-solid fa-box-open"></i></div>
            <div class="overflow-hidden"><p class="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider">Barang Terjual</p><p class="font-extrabold text-lg md:text-xl text-slate-900 font-mono truncate mt-0.5">${itemTerjual} Unit</p></div>
        </div>
        ${!adminLevel ? `
        <div class="bg-white rounded-2xl p-5 shadow-sm border border-slate-100 hover:-translate-y-1 hover:shadow-lg transition duration-200 flex items-center gap-4 relative overflow-hidden">
            <div class="absolute top-0 left-0 w-1 h-full bg-gradient-to-b from-amber-500 to-orange-600"></div>
            <div class="w-12 h-12 rounded-2xl bg-gradient-to-br from-amber-500 to-orange-600 text-white flex items-center justify-center text-xl shrink-0 shadow-lg shadow-amber-500/25"><i class="fa-solid fa-cubes-stacked"></i></div>
            <div class="overflow-hidden"><p class="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider">${canViewAllStock() ? 'Stok Ready All Gudang' : 'Stok Ready Cabang'}</p><p class="font-extrabold text-lg md:text-xl text-slate-900 font-mono truncate mt-0.5">${totalStokReady} Unit <span class="text-[11px] font-bold text-slate-400">(${totalTipeReady} item)</span></p></div>
        </div>` : ''}
        <div class="bg-white rounded-2xl p-5 shadow-sm border border-slate-100 hover:-translate-y-1 hover:shadow-lg transition duration-200 flex items-center gap-4 relative overflow-hidden admin-only">
            <div class="absolute top-0 left-0 w-1 h-full bg-gradient-to-b from-cyan-500 to-sky-600"></div>
            <div class="w-12 h-12 rounded-2xl bg-gradient-to-br from-cyan-500 to-sky-600 text-white flex items-center justify-center text-xl shrink-0 shadow-lg shadow-cyan-500/25"><i class="fa-solid fa-users"></i></div>
            <div class="overflow-hidden"><p class="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider">Pelanggan Aktif</p><p class="font-extrabold text-lg md:text-xl text-slate-900 font-mono truncate mt-0.5">${totalPlg} Org</p></div>
        </div>
        <div class="bg-white rounded-2xl p-5 shadow-sm border border-slate-100 hover:-translate-y-1 hover:shadow-lg transition duration-200 flex items-center gap-4 relative overflow-hidden admin-only">
            <div class="absolute top-0 left-0 w-1 h-full bg-gradient-to-b from-violet-500 to-purple-600"></div>
            <div class="w-12 h-12 rounded-2xl bg-gradient-to-br from-violet-500 to-purple-600 text-white flex items-center justify-center text-xl shrink-0 shadow-lg shadow-violet-500/25"><i class="fa-solid fa-chart-line"></i></div>
            <div class="overflow-hidden"><p class="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider">Laba Bersih Hari Ini</p><p class="font-extrabold text-lg md:text-xl text-purple-600 font-mono truncate mt-0.5">${formatRp(labaHariIni)}</p></div>
        </div>
    </div>

    <div class="grid grid-cols-1 ${adminLevel ? 'lg:grid-cols-3' : ''} gap-6">
        <div class="lg:col-span-2 bg-white rounded-2xl p-6 shadow-sm border border-slate-100 admin-only">
            <div class="flex justify-between items-center mb-4">
                <div>
                    <h3 class="font-extrabold text-slate-800 text-base">Grafik Tren Penjualan 7 Hari</h3>
                    <p class="text-[11px] font-semibold text-slate-400">Akumulasi omset lunas harian</p>
                </div>
                <span class="text-[10px] font-extrabold uppercase tracking-wider bg-blue-50 text-blue-600 border border-blue-100 px-3 py-1 rounded-full">7 Hari Terakhir</span>
            </div>
            <div class="relative w-full h-64"><canvas id="dashChart"></canvas></div>
        </div>
        <div class="bg-white rounded-2xl p-6 shadow-sm border border-slate-100 flex flex-col">
            <h3 class="font-extrabold text-slate-800 text-base mb-1">Akses Cepat Operasional</h3>
            <p class="text-[11px] font-semibold text-slate-400 mb-4">Pintasan sesuai hak akses akun Anda</p>
            <div class="grid grid-cols-2 ${!adminLevel ? 'md:grid-cols-4' : ''} gap-3 flex-1">
                ${quickCards.join('')}
            </div>
        </div>
    </div>`; 
}
function renderChartDasbor() {
    let canvas = document.getElementById('dashChart');
    if(!canvas) return;
    if(chartDash !== null) chartDash.destroy();
    let ctx = canvas.getContext('2d');
    let labels = [];
    let dataOmset = [];
    for(let i=6; i>=0; i--) {
        let d = new Date();
        d.setDate(d.getDate() - i);
        let dateStr = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, '0') + "-" + String(d.getDate()).padStart(2, '0');
        let labelStr = d.getDate() + '/' + (d.getMonth()+1);
        let omsetHariIni = 0;
        if(state.data.penjualan) {
            state.data.penjualan.forEach(j => {
                let dJ = parseTanggalLokal(j.Waktu);
                let wktJual = dJ.getFullYear() + "-" + String(dJ.getMonth() + 1).padStart(2, '0') + "-" + String(dJ.getDate()).padStart(2, '0');
                if(wktJual === dateStr && j.Status !== 'RETUR' && j.Status !== 'SO/PESANAN' && j.Status !== 'PESANAN') omsetHariIni += parseFloat(j.Total_Akhir || 0);
            });
        }
        labels.push(labelStr);
        dataOmset.push(omsetHariIni);
    }
    let gradient = ctx.createLinearGradient(0, 0, 0, 260);
    gradient.addColorStop(0, 'rgba(37, 99, 235, 0.28)');
    gradient.addColorStop(1, 'rgba(79, 70, 229, 0.01)');
    chartDash = new Chart(ctx, {
        type: 'line',
        data: {
            labels: labels,
            datasets: [{
                label: 'Omset',
                data: dataOmset,
                borderColor: '#2563eb',
                borderWidth: 3,
                pointBackgroundColor: '#ffffff',
                pointBorderColor: '#2563eb',
                pointBorderWidth: 2.5,
                pointRadius: 4,
                pointHoverRadius: 6,
                backgroundColor: gradient,
                fill: true,
                tension: 0.38
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: {
                    backgroundColor: '#0f172a',
                    padding: 10,
                    cornerRadius: 10,
                    callbacks: { label: (c) => ' Omset: ' + formatRp(c.parsed.y) }
                }
            },
            scales: {
                y: { grid: { color: 'rgba(148, 163, 184, 0.14)' }, ticks: { font: { size: 10, weight: 'bold' } } },
                x: { grid: { display: false }, ticks: { font: { size: 11, weight: 'bold' } } }
            }
        }
    });
}

// ====================================================================
// VIEW & FUNGSI: POS KASIR
// ====================================================================
function viewPOS() { 
    let rawMetode = JSON.parse(localStorage.getItem('sanstech_list-metode') || '["Tunai", "QRIS", "Transfer", "Kredit"]');
    
    let savedMetode = [];
    let seenMetode = new Set();
    rawMetode.forEach(m => {
        let mUp = m.toUpperCase().trim();
        if(!seenMetode.has(mUp)) {
            seenMetode.add(mUp);
            savedMetode.push(m);
        }
    });

    let upperMetode = savedMetode.map(m => m.toUpperCase().trim());
    if(!upperMetode.includes("TUNAI")) savedMetode.unshift("Tunai"); 
    if(!upperMetode.includes("QRIS")) savedMetode.push("QRIS"); 
    if(!upperMetode.includes("TRANSFER")) savedMetode.push("Transfer"); 
    
    let btnMetodeHtml = "";
    let optMetodeAllHtml = ""; 
    
    savedMetode.forEach(m => {
        let safeId = m.replace(/[^a-zA-Z0-9]/g, '_'); 
        let activeClass = (state.metodeBayar === m) ? "border-blue-600 bg-blue-50 text-blue-700" : "border-slate-100 text-slate-500";
        
        btnMetodeHtml += `<button onclick="pilihMetodePOS('${m}')" id="btn-m-${safeId}" class="btn-metode-pos py-2.5 rounded-lg border-2 ${activeClass} font-bold text-xs transition uppercase">${m}</button>`;
        optMetodeAllHtml += `<option value="${m}">${m}</option>`; 
    });

    state.isSplitPayment = false;

    return `
    <div class="flex flex-col lg:flex-row gap-4 h-full"> 
        <div class="w-full lg:w-2/3 flex flex-col gap-4"> 
            <div class="bg-white p-4 rounded-2xl shadow-sm border border-slate-100 flex gap-2"> 
                <div class="relative flex-1"><i class="fa-solid fa-barcode absolute left-4 top-3.5 text-slate-400"></i><input type="text" id="pos-barcode" onkeypress="handleBarcodePOS(event)" class="w-full bg-slate-50 border border-slate-200 focus:border-blue-500 p-3 pl-11 rounded-xl outline-none font-bold text-sm" placeholder="Scan Barcode / ID..." autocomplete="off"></div> 
                <button onclick="bukaKamera('pos')" class="bg-blue-600 text-white w-12 h-12 rounded-xl shadow hover:bg-blue-700 transition flex items-center justify-center"><i class="fa-solid fa-camera text-xl"></i></button> 
                <button onclick="cariManualPOS()" class="bg-orange-500 text-white px-5 rounded-xl font-bold shadow-md hover:bg-orange-600 transition"><i class="fa-solid fa-magnifying-glass"></i> Cari</button> 
            </div> 
            <div id="pos-error" class="hidden text-xs font-bold text-red-500 bg-red-50 p-2 rounded-lg text-center border border-red-100"></div> 
            <div class="bg-white flex-1 rounded-2xl shadow-sm border border-slate-100 flex flex-col overflow-hidden min-h-[300px]"> 
                <div class="p-4 border-b border-slate-100 flex justify-between items-center bg-slate-50/50"><h3 class="font-black text-slate-800 text-sm">Item Keranjang</h3><span class="text-xs bg-blue-100 text-blue-700 px-2 py-1 rounded-md font-bold"><span id="pos-jml-item">0</span> Item</span></div> 
                <div id="pos-cart-list" class="flex-1 overflow-y-auto p-2 space-y-2"></div> 
            </div> 
        </div> 
        <div class="w-full lg:w-1/3 flex flex-col gap-4"> 
            <div class="bg-white p-6 rounded-2xl shadow-sm border border-slate-100 flex flex-col h-full relative"> 
                
                <!-- INPUT SALES BARU -->
                <p class="text-[10px] font-bold text-slate-400 mb-1">NAMA SALES / PROMOTOR</p> 
                <div class="relative mb-3">
                    <i class="fa-solid fa-user-tag absolute left-3 top-3.5 text-slate-400 text-xs"></i>
                    <input type="text" id="pos-sales" class="w-full border border-slate-200 p-3 pl-8 rounded-xl bg-slate-50 font-bold text-sm outline-none focus:border-blue-500" placeholder="Opsional: Ketik nama sales..." autocomplete="off">
                </div>

                <p class="text-[10px] font-bold text-slate-400 mb-1">PILIH PELANGGAN</p> 
                <div class="relative mb-6">
                    <div id="pos-plg-overlay" class="hidden fixed inset-0 z-30" onclick="togglePlgDropdown()"></div>
                    <input type="hidden" id="pos-pelanggan" value="UMUM">
                    <div class="w-full border border-slate-200 p-3 rounded-xl bg-slate-50 font-bold text-sm flex justify-between items-center cursor-pointer hover:border-blue-400 transition relative z-40" onclick="togglePlgDropdown()">
                        <span id="pos-plg-label" class="truncate text-slate-700">Pelanggan UMUM</span>
                        <i class="fa-solid fa-chevron-down text-slate-400 text-xs"></i>
                    </div>
                    <div id="pos-plg-dropdown" class="hidden absolute top-full left-0 w-full mt-1 bg-white border border-slate-200 rounded-xl shadow-2xl z-50 flex-col overflow-hidden max-h-60">
                        <div class="p-2 border-b border-slate-100 sticky top-0 bg-white">
                            <div class="relative">
                                <i class="fa-solid fa-search absolute left-3 top-2.5 text-slate-400 text-xs"></i>
                                <input type="text" id="pos-plg-search" onkeyup="filterListPelanggan()" class="w-full bg-slate-50 border border-slate-200 p-2 pl-8 rounded-lg text-xs font-bold outline-none focus:border-blue-500" placeholder="Ketik cari nama..." autocomplete="off">
                            </div>
                        </div>
                        <div id="pos-plg-list" class="overflow-y-auto flex-1 p-1 space-y-1"></div>
                    </div>
                </div>
                
                <div class="bg-slate-900 text-white p-5 rounded-xl text-center mb-6 shadow-inner">
                    <div class="flex justify-between text-xs text-slate-400 font-bold mb-1 border-b border-slate-700 pb-2 items-center"><span>Subtotal:</span><span id="pos-subtotal-rp">Rp 0</span></div>
                    <div class="flex justify-between items-center text-xs text-orange-400 font-bold mb-1 border-b border-slate-700 pb-2 pt-1"><span>Diskon (Rp):</span><input type="text" inputmode="numeric" id="pos-input-diskon" value="0" onkeyup="formatInputRibuan(this); renderKeranjangPOS()" onchange="formatInputRibuan(this); renderKeranjangPOS()" class="w-28 bg-slate-800 border border-slate-600 focus:border-orange-500 text-right p-1.5 rounded outline-none text-orange-400 font-black"></div>
                    <div class="flex justify-between text-xs text-red-400 font-bold mb-2 pt-1 items-center"><span>Pajak PPN:</span><span id="pos-pajak-rp">+ Rp 0</span></div>
                    <p class="text-[10px] font-bold text-slate-400 mb-1 uppercase tracking-widest mt-2">Total Tagihan</p>
                    <p class="font-black text-3xl md:text-4xl tracking-tight text-emerald-400" id="pos-total-rp">Rp 0</p>
                </div> 

                <label class="flex items-center gap-2 mb-3 cursor-pointer bg-orange-50 border border-orange-100 p-3 rounded-xl"><input type="checkbox" id="pos-is-so" onchange="toggleDP(this.checked)" class="w-4 h-4 rounded text-orange-600"><span class="text-xs font-bold text-orange-700">Tandai sbg Pre-Order (PO)</span></label> 
                <div id="area-dp" class="hidden mb-6 bg-orange-100 p-4 rounded-xl border border-orange-200">
                    <div class="flex justify-between items-center text-xs text-orange-800 font-bold mb-2"><span>Uang Muka / DP (Rp):</span><input type="text" inputmode="numeric" id="pos-input-dp" value="0" onkeyup="formatInputRibuan(this); renderKeranjangPOS()" onchange="formatInputRibuan(this); renderKeranjangPOS()" class="w-28 bg-white border border-orange-300 focus:border-orange-500 text-right p-1.5 rounded outline-none font-black text-orange-600"></div>
                    <div class="flex justify-between items-center text-xs text-red-600 font-black pt-2 border-t border-orange-200"><span>Sisa Tagihan:</span><span id="pos-sisa-rp">Rp 0</span></div>
                </div>

                <p class="text-[10px] font-bold text-slate-400 mb-2 uppercase">Metode Pembayaran</p> 
                <div id="area-metode-single" class="grid grid-cols-2 gap-2 mb-3">
                    ${btnMetodeHtml}
                </div> 

                <label class="flex items-center gap-2 mb-4 cursor-pointer p-2.5 bg-slate-50 border border-slate-200 rounded-xl hover:bg-slate-100 transition shadow-sm">
                    <input type="checkbox" id="pos-is-split" onchange="toggleSplitPayment(this.checked)" class="w-4 h-4 rounded text-blue-600">
                    <span class="text-xs font-black text-slate-700">Split Payment / Leasing (2 Metode)</span>
                </label>

                <div id="area-split-payment" class="hidden mb-4 p-3.5 bg-blue-50 border border-blue-200 rounded-xl space-y-3 shadow-inner">
                    <p class="text-[10px] font-black text-blue-800 uppercase tracking-widest border-b border-blue-200 pb-1">Pembayaran 1</p>
                    <div class="flex gap-2 items-center">
                        <select id="split-m1" class="w-1/2 border border-blue-300 p-2.5 rounded-lg font-bold text-xs outline-none bg-white focus:border-blue-500">${optMetodeAllHtml}</select>
                        <input type="text" inputmode="numeric" id="split-n1" onkeyup="formatInputRibuan(this); hitungSplitPOS()" placeholder="Rp Nominal 1" class="w-1/2 border border-blue-300 p-2.5 rounded-lg font-black text-xs text-right outline-none bg-white focus:border-blue-500">
                    </div>
                    <p class="text-[10px] font-black text-blue-800 uppercase tracking-widest border-b border-blue-200 pb-1 mt-2">Pembayaran 2 (Leasing/Lainnya)</p>
                    <div class="flex gap-2 items-center">
                        <select id="split-m2" class="w-1/2 border border-blue-300 p-2.5 rounded-lg font-bold text-xs outline-none bg-white focus:border-blue-500">${optMetodeAllHtml}</select>
                        <input type="text" inputmode="numeric" id="split-n2" onkeyup="formatInputRibuan(this); hitungSplitPOS()" placeholder="Rp Nominal 2" class="w-1/2 border border-blue-300 p-2.5 rounded-lg font-black text-xs text-right outline-none bg-white focus:border-blue-500">
                    </div>
                    <p id="split-err" class="hidden text-[10px] text-red-500 font-bold bg-red-100 p-1.5 rounded mt-2 text-center border border-red-200"></p>
                    <p id="split-info" class="hidden text-[10px] text-emerald-600 font-bold bg-emerald-100 p-1.5 rounded mt-2 text-center border border-emerald-200"></p>
                </div>

                <button id="btn-show-qris" onclick="tampilkanQrisBayar()" class="hidden w-full border-2 border-emerald-500 text-emerald-600 font-bold py-2.5 rounded-xl mb-3 hover:bg-emerald-50 transition"><i class="fa-solid fa-qrcode mr-2"></i> Tampilkan QRIS</button> 
                
                <div id="area-bayar" class="mt-auto"><button onclick="prosesCheckoutPOS()" id="btn-checkout" class="w-full bg-emerald-500 hover:bg-emerald-600 text-white font-black py-4 rounded-xl shadow-lg transition text-base"><i class="fa-solid fa-check-circle mr-2"></i> BAYAR SEKARANG</button></div> 
                <div id="area-setelah-bayar" class="hidden mt-auto flex-col gap-2">
                    <button onclick="cetakUlangStruk()" class="w-full bg-blue-500 text-white font-black py-3 rounded-xl shadow-md transition hover:bg-blue-600"><i class="fa-solid fa-print mr-2"></i> Cetak Struk</button>
                    <button onclick="salinTeksStruk()" class="w-full bg-indigo-50 text-indigo-700 font-black py-3 rounded-xl shadow-md transition hover:bg-indigo-100"><i class="fa-solid fa-copy text-lg mr-2"></i> Salin Struk</button>
                    <button onclick="bukaModalWA()" class="w-full bg-emerald-500 text-white font-black py-3 rounded-xl shadow-md transition hover:bg-emerald-600"><i class="fa-brands fa-whatsapp text-lg mr-2"></i> Kirim WhatsApp</button>
                    <button onclick="resetKasir()" class="w-full bg-slate-200 text-slate-700 font-black py-3 rounded-xl mt-3 shadow transition hover:bg-slate-300"><i class="fa-solid fa-rotate-right mr-2"></i> Transaksi Baru</button>
                </div> 
            </div> 
        </div> 
    </div> 
    <div id="modal-cari-pos" class="fixed inset-0 bg-black/60 z-50 hidden items-center justify-center p-4"><div class="bg-white rounded-2xl w-full max-w-lg h-[80vh] flex flex-col overflow-hidden shadow-2xl"><div class="p-4 border-b flex justify-between items-center"><h3 class="font-black text-lg">Pilih Produk</h3><button onclick="document.getElementById('modal-cari-pos').classList.add('hidden')" class="text-red-500"><i class="fa-solid fa-xmark text-xl"></i></button></div><div class="p-4"><input type="text" id="pos-cari-input" onkeyup="renderListCariPOS()" class="w-full border p-3 rounded-xl font-bold bg-slate-50 outline-none focus:border-blue-500" placeholder="Ketik nama produk..."></div><div id="pos-hasil-cari" class="flex-1 overflow-y-auto p-2 space-y-2"></div></div></div> `; 
}
function toggleSplitPayment(isChecked) {
    state.isSplitPayment = isChecked;
    if(isChecked) {
        document.getElementById('area-metode-single').classList.add('hidden');
        document.getElementById('area-split-payment').classList.remove('hidden');
        document.getElementById('btn-show-qris').classList.add('hidden'); 
        hitungSplitPOS();
    } else {
        document.getElementById('area-metode-single').classList.remove('hidden');
        document.getElementById('area-split-payment').classList.add('hidden');
        pilihMetodePOS(state.metodeBayar); 
    }
}

function hitungSplitPOS() {
    if(!state.isSplitPayment) return;
    let totalAsli = state.isSO ? state.posTemp.dp : state.posTemp.total_akhir; 
    let val1 = parseAngka(document.getElementById('split-n1').value);
    let val2 = parseAngka(document.getElementById('split-n2').value);
    
    let err = document.getElementById('split-err');
    let info = document.getElementById('split-info');
    
    let totalSplit = val1 + val2;

    if (totalSplit < totalAsli && totalSplit > 0) {
        err.innerText = "Nominal Split KURANG dari Tagihan (" + formatRp(totalAsli) + ")";
        err.classList.remove('hidden');
        info.classList.add('hidden');
    } else if (totalSplit > totalAsli) {
        let margin = totalSplit - totalAsli;
        info.innerHTML = `<i class="fa-solid fa-circle-info"></i> Terdapat penambahan DP (Uang Muka): <br><b>+ ${formatRp(margin)}</b>`;
        info.classList.remove('hidden');
        err.classList.add('hidden');
    } else {
        err.classList.add('hidden');
        info.classList.add('hidden');
    }
}

// LOGIKA BARU UNTUK CUSTOM DROPDOWN PELANGGAN KASIR
function setPilihanPelanggan() { 
    if(!document.getElementById('pos-plg-list')) return; 
    window.tempDataPelanggan = state.data.pelanggan || [];
    renderListPelangganPOS(window.tempDataPelanggan);
}

function renderListPelangganPOS(data) {
    let html = `<div onclick="pilihPelangganPOS('UMUM', 'Pelanggan UMUM')" class="p-2 hover:bg-blue-50 rounded-lg cursor-pointer transition flex justify-between items-center"><span class="font-bold text-sm text-slate-800">Pelanggan UMUM</span><span class="text-[9px] font-black text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200">UMUM</span></div>`; 
    if(data && data.length > 0) { 
        data.forEach(p => { 
            let nama = String(p.Nama_Pelanggan || '');
            let id = String(p.ID_Pelanggan || '');
            let safeId = id.replace(/'/g, "\\'");
            let safeNama = nama.replace(/'/g, "\\'");
            html += `<div onclick="pilihPelangganPOS('${safeId}', '${safeNama}')" class="p-2 hover:bg-blue-50 rounded-lg cursor-pointer transition flex justify-between items-center group">
                <span class="font-bold text-sm text-slate-700 truncate pr-2 group-hover:text-blue-700">${nama}</span>
                <span class="text-[9px] font-black text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200 group-hover:text-blue-600 group-hover:border-blue-200 shrink-0">${id}</span>
            </div>`; 
        }); 
    } 
    document.getElementById('pos-plg-list').innerHTML = html; 
}

function togglePlgDropdown() {
    let drop = document.getElementById('pos-plg-dropdown');
    let overlay = document.getElementById('pos-plg-overlay');
    let search = document.getElementById('pos-plg-search');
    if(drop.classList.contains('hidden')) {
        drop.classList.replace('hidden', 'flex');
        overlay.classList.remove('hidden');
        search.value = "";
        renderListPelangganPOS(window.tempDataPelanggan);
        setTimeout(() => search.focus(), 100);
    } else {
        drop.classList.replace('flex', 'hidden');
        overlay.classList.add('hidden');
    }
}

function filterListPelanggan() {
    let val = document.getElementById('pos-plg-search').value.toLowerCase().trim();
    if(!val) {
        renderListPelangganPOS(window.tempDataPelanggan);
        return;
    }
    let fData = window.tempDataPelanggan.filter(p => 
        String(p.Nama_Pelanggan).toLowerCase().includes(val) || 
        String(p.ID_Pelanggan).toLowerCase().includes(val)
    );
    renderListPelangganPOS(fData);
}

function pilihPelangganPOS(id, nama) {
    document.getElementById('pos-pelanggan').value = id;
    document.getElementById('pos-plg-label').innerText = nama;
    togglePlgDropdown();
}

function pilihMetodePOS(m) { 
    state.metodeBayar = m; 
    document.querySelectorAll('.btn-metode-pos').forEach(b => {
        b.className = "btn-metode-pos py-2.5 rounded-lg border-2 border-slate-100 text-slate-500 font-bold text-xs transition uppercase";
    });
    let safeId = m.replace(/[^a-zA-Z0-9]/g, '_');
    let sel = document.getElementById('btn-m-' + safeId); 
    if(sel) sel.className = "btn-metode-pos py-2.5 rounded-lg border-2 border-blue-600 bg-blue-50 text-blue-700 font-bold text-xs transition uppercase"; 
    
    if (m.toUpperCase().includes('QRIS') && !state.isSplitPayment) { 
        document.getElementById('btn-show-qris').classList.remove('hidden'); 
    } else { 
        document.getElementById('btn-show-qris').classList.add('hidden'); 
    } 
}

function toggleDP(isChecked) {
    state.isSO = isChecked;
    if(isChecked) {
        document.getElementById('area-dp').classList.remove('hidden');
    } else {
        document.getElementById('area-dp').classList.add('hidden');
        if(document.getElementById('pos-input-dp')) document.getElementById('pos-input-dp').value = "0";
    }
    renderKeranjangPOS();
}

function handleBarcodePOS(e) { 
    if(e.key === "Enter") { 
        let val = document.getElementById('pos-barcode').value.trim(); 
        if(!val) return; 
        let roleNorm = String(state.role).toUpperCase().replace(/\s+/g, '');
        let myCab = String(state.cabang || 'Pusat').toUpperCase().trim();
        let prdList = state.data.produk.filter(p => {
            let matchKode = String(p.Barcode) === val || String(p.ID_Produk) === val;
            if (!matchKode) return false;
            if (roleNorm !== 'SUPERADMIN' && myCab !== 'SEMUA' && myCab !== 'ALL' && myCab !== 'ALL GUDANG') {
                return String(p.Cabang || 'Pusat').toUpperCase().trim() === myCab;
            }
            return true;
        }); 
        let prd = null;
        if(prdList.length > 0) prd = prdList.find(p => parseFloat(p.Stok_Saat_Ini) > 0) || prdList[0];
        let errEl = document.getElementById('pos-error'); 
        if(prd) { 
            errEl.classList.add('hidden'); 
            eksekusiTambahKeranjang(prd); 
        } else { 
            errEl.innerText = "Barcode tidak ditemukan di cabang Anda atau Stok Kosong!"; 
            errEl.classList.remove('hidden'); 
        } 
        document.getElementById('pos-barcode').value = ""; 
    } 
}
function cariManualPOS() { document.getElementById('modal-cari-pos').classList.remove('hidden'); renderListCariPOS(); }
function renderListCariPOS() { 
    let val = document.getElementById('pos-cari-input').value.toLowerCase(); 
    let roleNorm = String(state.role).toUpperCase().replace(/\s+/g, '');
    let myCab = String(state.cabang || 'Pusat').toUpperCase().trim();
    let html = ""; 
    state.data.produk.forEach(p => { 
        if (roleNorm !== 'SUPERADMIN' && myCab !== 'SEMUA' && myCab !== 'ALL' && myCab !== 'ALL GUDANG') {
            if (String(p.Cabang || 'Pusat').toUpperCase().trim() !== myCab) return;
        }
        let nm = String(p.Nama_Produk || "").toLowerCase();
        let id = String(p.ID_Produk || "").toLowerCase();
        let bc = String(p.Barcode || "").toLowerCase();
        let wr = String(p.Warna || "").toLowerCase();
        if(nm.includes(val) || id.includes(val) || bc.includes(val) || wr.includes(val)) { 
            let disabled = (!state.isSO && parseFloat(p.Stok_Saat_Ini) <= 0) ? "opacity-50 pointer-events-none" : ""; 
            let stokTeks = (parseFloat(p.Stok_Saat_Ini) <= 0) ? '<span class="text-red-500">Habis</span>' : p.Stok_Saat_Ini; 
            let badgeCabang = (roleNorm === 'SUPERADMIN' || myCab === 'SEMUA' || myCab === 'ALL' || myCab === 'ALL GUDANG') ? `<span class="text-[8px] bg-blue-100 text-blue-700 px-1 py-0.5 rounded ml-1">${escapeHtml(p.Cabang||'Pusat')}</span>` : '';
            
            let infoImei = p.Barcode && p.Barcode !== '-' ? `<span class="text-[9px] bg-slate-100 border border-slate-200 text-slate-600 px-1.5 py-0.5 rounded mr-1 inline-block mt-1 font-mono"><i class="fa-solid fa-barcode text-slate-400 mr-1"></i>${escapeHtml(p.Barcode)}</span>` : '';
            let infoWarna = p.Warna && p.Warna !== '-' ? `<span class="text-[9px] bg-slate-100 border border-slate-200 text-slate-600 px-1.5 py-0.5 rounded mr-1 inline-block mt-1"><i class="fa-solid fa-palette text-slate-400 mr-1"></i>${escapeHtml(p.Warna)}</span>` : '';

            html += `<div onclick="eksekusiTambahKeranjangDariManual('${escapeJsStr(p.ID_Produk)}')" class="p-3 border rounded-xl flex justify-between items-center cursor-pointer hover:bg-blue-50 transition ${disabled}">
                <div class="flex-1 pr-2">
                    <p class="font-bold text-sm text-slate-800 leading-tight">${escapeHtml(p.Nama_Produk)} ${badgeCabang}</p>
                    <div>${infoImei}${infoWarna}</div>
                    <p class="text-[10px] font-bold text-slate-500 mt-1.5">Stok: ${stokTeks}</p>
                </div>
                <div class="font-black text-blue-600 whitespace-nowrap">${formatRp(p.Harga_Jual)}</div>
            </div>`; 
        } 
    }); 
    document.getElementById('pos-hasil-cari').innerHTML = html || `<div class="p-6 text-center text-xs font-bold text-slate-400">Produk tidak ditemukan.</div>`; 
}

function eksekusiTambahKeranjangDariManual(id) { let prd = state.data.produk.find(p => String(p.ID_Produk) === id); if(prd) eksekusiTambahKeranjang(prd); document.getElementById('modal-cari-pos').classList.add('hidden'); }

function eksekusiTambahKeranjang(prd) { 
    let idx = state.keranjangPOS.findIndex(x => String(x.id_produk) === String(prd.ID_Produk)); 
    if(idx > -1) { 
        if(!state.isSO && state.keranjangPOS[idx].qty >= parseFloat(prd.Stok_Saat_Ini)) { document.getElementById('pos-error').innerText = `Stok tersisa ${prd.Stok_Saat_Ini}!`; document.getElementById('pos-error').classList.remove('hidden'); return; } 
        state.keranjangPOS[idx].qty += 1; state.keranjangPOS[idx].total = state.keranjangPOS[idx].qty * state.keranjangPOS[idx].harga; 
    } else { 
        if(!state.isSO && parseFloat(prd.Stok_Saat_Ini) <= 0) { document.getElementById('pos-error').innerText = `Gagal! Stok ${prd.Nama_Produk} kosong / sudah terjual! Centang PO dulu.`; document.getElementById('pos-error').classList.remove('hidden'); return; } 
        
        state.keranjangPOS.push({ 
            id_produk: prd.ID_Produk, 
            nama: prd.Nama_Produk, 
            harga: parseFloat(prd.Harga_Jual), 
            qty: 1, 
            total: parseFloat(prd.Harga_Jual),
            barcode: prd.Barcode,
            warna: prd.Warna
        }); 
    } 
    document.getElementById('pos-error').classList.add('hidden'); renderKeranjangPOS(); 
}

function ubahQtyPOS(idx, aksi) { if(aksi==='+') { let prd = state.data.produk.find(x => String(x.ID_Produk) === String(state.keranjangPOS[idx].id_produk)); if(!state.isSO && state.keranjangPOS[idx].qty >= parseFloat(prd.Stok_Saat_Ini)) return; state.keranjangPOS[idx].qty++; } else { state.keranjangPOS[idx].qty--; if(state.keranjangPOS[idx].qty <= 0) state.keranjangPOS.splice(idx, 1); } if(state.keranjangPOS[idx]) { state.keranjangPOS[idx].total = state.keranjangPOS[idx].qty * state.keranjangPOS[idx].harga; } renderKeranjangPOS(); }

function renderKeranjangPOS() { 
  let list = document.getElementById('pos-cart-list'); let subtotal = 0; let jml = 0; let html = ""; 
  if(state.keranjangPOS.length === 0) { list.innerHTML = `<div class="text-center py-10 text-slate-300"><i class="fa-solid fa-cart-shopping text-5xl mb-3"></i><p class="font-bold text-sm">Keranjang Kosong</p></div>`; } 
  else { 
    state.keranjangPOS.forEach((k, i) => { 
        subtotal += k.total; jml += k.qty; 
        
        let detailK = "";
        if(k.barcode && k.barcode !== '-') detailK += ` | ${k.barcode}`;
        if(k.warna && k.warna !== '-') detailK += ` | ${k.warna}`;
        let textDetail = detailK !== "" ? `<p class="text-[9px] font-mono text-slate-400 mt-0.5 truncate w-32 md:w-48">${detailK.substring(3)}</p>` : "";
        
        html += `<div class="bg-white border rounded-xl p-3 flex justify-between items-center shadow-sm mb-2">
            <div class="flex-1">
                <p class="font-bold text-sm text-slate-700 truncate w-32 md:w-48">${k.nama}</p>
                ${textDetail}
                <p class="text-[10px] font-bold text-slate-500 mt-1">${formatRp(k.harga)}</p>
            </div>
            <div class="flex items-center gap-3">
                <div class="flex items-center bg-slate-100 rounded-lg overflow-hidden border border-slate-200">
                    <button onclick="ubahQtyPOS(${i}, '-')" class="px-2 py-1 text-slate-500 hover:bg-slate-200 transition"><i class="fa-solid fa-minus text-[10px]"></i></button>
                    <span class="text-xs font-black w-6 text-center">${k.qty}</span>
                    <button onclick="ubahQtyPOS(${i}, '+')" class="px-2 py-1 text-slate-500 hover:bg-slate-200 transition"><i class="fa-solid fa-plus text-[10px]"></i></button>
                </div>
                <p class="font-black text-sm text-blue-600 w-20 text-right">${formatRp(k.total)}</p>
            </div>
        </div>`; 
    }); 
    list.innerHTML = html; 
  } 
  
  let elDiskon = document.getElementById('pos-input-diskon');
  let diskonNominal = elDiskon ? parseAngka(elDiskon.value) : 0;
  if(diskonNominal > subtotal) { diskonNominal = subtotal; if(elDiskon) elDiskon.value = diskonNominal.toLocaleString('id-ID'); } 
  
  let subtotalSetelahDiskon = subtotal - diskonNominal;
  let pajakPersen = parseFloat(localStorage.getItem('sanstech_pajak') || 0); 
  let pajakNominal = subtotalSetelahDiskon * (pajakPersen / 100); 
  let grandTotal = subtotalSetelahDiskon + pajakNominal;
  
  let elDP = document.getElementById('pos-input-dp');
  let dpNominal = (state.isSO && elDP) ? parseAngka(elDP.value) : 0;
  if(dpNominal > grandTotal) { dpNominal = grandTotal; if(elDP) elDP.value = dpNominal.toLocaleString('id-ID'); }
  let sisaTagihan = state.isSO ? (grandTotal - dpNominal) : 0;
  if(document.getElementById('pos-sisa-rp')) document.getElementById('pos-sisa-rp').innerText = formatRp(sisaTagihan);

  document.getElementById('pos-subtotal-rp').innerText = formatRp(subtotal); 
  document.getElementById('pos-pajak-rp').innerText = "+ " + formatRp(pajakNominal); 
  document.getElementById('pos-total-rp').innerText = formatRp(grandTotal); 
  document.getElementById('pos-jml-item').innerText = jml; 
  
  state.posTemp = { subtotal: subtotal, diskon: diskonNominal, pajak: pajakNominal, total_akhir: grandTotal, dp: dpNominal, sisa: sisaTagihan };
  
  hitungSplitPOS(); 
}

function tampilkanQrisBayar() { let tot = state.isSO ? state.posTemp.dp : state.posTemp.total_akhir; document.getElementById('qris-total-bayar').innerText = formatRp(tot); let qrisSaved = localStorage.getItem('sanstech_qris_image'); if(qrisSaved) { document.getElementById('qris-tampil-bayar').src = qrisSaved; document.getElementById('qris-tampil-bayar').classList.remove('hidden'); document.getElementById('qris-belum-diatur').classList.add('hidden'); } else { document.getElementById('qris-tampil-bayar').classList.add('hidden'); document.getElementById('qris-belum-diatur').classList.remove('hidden'); } document.getElementById('modal-qris-bayar').style.display='flex'; }

function resetKasir() { 
    if(document.getElementById('pos-input-diskon')) document.getElementById('pos-input-diskon').value = "0";
    if(document.getElementById('pos-input-dp')) document.getElementById('pos-input-dp').value = "0";
    if(document.getElementById('pos-sales')) document.getElementById('pos-sales').value = ""; // RESET NAMA SALES
    pilihMetodePOS("Tunai"); 
    if(document.getElementById('pos-is-so')) { document.getElementById('pos-is-so').checked = false; toggleDP(false); } 
    if(document.getElementById('pos-is-split')) { document.getElementById('pos-is-split').checked = false; toggleSplitPayment(false); document.getElementById('split-n1').value = ""; document.getElementById('split-n2').value = ""; }
    
    state.keranjangPOS = []; 
    renderKeranjangPOS(); 
    
    if(document.getElementById('pos-pelanggan')) document.getElementById('pos-pelanggan').value = "UMUM";
    if(document.getElementById('pos-plg-label')) document.getElementById('pos-plg-label').innerText = "Pelanggan UMUM";

    document.getElementById('area-setelah-bayar').classList.replace('flex','hidden'); 
    document.getElementById('area-bayar').classList.remove('hidden'); 
    document.getElementById('pos-barcode').focus(); 
}
function cetakUlangStruk() { if(lastInvoice) jalankanCetakStruk(lastInvoice, lastTotal); }
function bukaModalWA() { document.getElementById('input-wa-pelanggan').value = ""; document.getElementById('modal-wa').classList.replace('hidden','flex'); }

function eksekusiKirimWA() { 
    let hp = document.getElementById('input-wa-pelanggan').value.trim(); 
    if(!hp) return showInlineNotif('error', 'Nomor WA wajib diisi!'); 
    if(hp.startsWith('0')) hp = '62' + hp.substring(1); 
    let defaultTemplate = "*[NAMA_TOKO]*\n--------------------\n*INVOICE:* [INVOICE]\n*TOTAL TAGIHAN:* [TOTAL]\n*METODE:* [METODE]\n--------------------\nTerima kasih!"; 
    let template = localStorage.getItem('sanstech_wa_template') || defaultTemplate; 
    let namaToko = localStorage.getItem('sanstech_nama_toko') || "BLANGKON ERP"; 
    if(state.cabang && String(state.cabang).toUpperCase() !== 'PUSAT') {
        if(namaToko.toUpperCase().includes('PUSAT')) { namaToko = namaToko.replace(/PUSAT/i, state.cabang.toUpperCase()); } 
        else { namaToko = namaToko + " " + state.cabang.toUpperCase(); }
    }
    let mtd = window.lastPrintedMetode || "Tunai";
    let teks = template.replace('[NAMA_TOKO]', namaToko).replace('[INVOICE]', lastInvoice).replace('[TOTAL]', formatRp(lastTotal)).replace('[METODE]', mtd); 
    window.open(`https://wa.me/${hp}?text=${encodeURIComponent(teks)}`, '_blank'); 
    document.getElementById('modal-wa').classList.replace('flex','hidden'); 
}

function salinTeksStruk() { 
    let namaToko = localStorage.getItem('sanstech_nama_toko') || "BLANGKON ERP"; 
    if(state.cabang && String(state.cabang).toUpperCase() !== 'PUSAT') {
        if(namaToko.toUpperCase().includes('PUSAT')) { namaToko = namaToko.replace(/PUSAT/i, state.cabang.toUpperCase()); } 
        else { namaToko = namaToko + " " + state.cabang.toUpperCase(); }
    }
    let mtd = window.lastPrintedMetode || "Tunai";
    let teks = `*${namaToko}*\n--------------------\n*INV:* ${lastInvoice}\n*TOTAL:* ${formatRp(lastTotal)}\n*METODE:* ${mtd}\n--------------------\nTerima kasih!`; 
    navigator.clipboard.writeText(teks).then(() => { showInlineNotif('success', 'Teks Struk Berhasil Disalin!'); }).catch(err => { showInlineNotif('error', 'Gagal Salin Teks!'); }); 
}

async function prosesCheckoutPOS() { 
    if(state.keranjangPOS.length === 0) return showInlineNotif('error', 'Keranjang kosong!'); 
    let plgId = document.getElementById('pos-pelanggan').value; 
    let totalNominal = state.posTemp.total_akhir; 
    
    // TANGKAP NAMA SALES + KASIR
    let namaSales = document.getElementById('pos-sales') ? document.getElementById('pos-sales').value.trim() : "";
    let kasirTransaksi = namaSales ? `${state.user} (Sales: ${namaSales})` : state.user;
    state.posTemp.kasir_cetak = kasirTransaksi; // SIMPAN SEMENTARA UNTUK STRUK
    
    let finalMetode = state.metodeBayar;
    let marginLeasing = 0;

    if(state.isSplitPayment) {
        let totalAsli = state.isSO ? state.posTemp.dp : state.posTemp.total_akhir;
        let v1 = parseAngka(document.getElementById('split-n1').value);
        let v2 = parseAngka(document.getElementById('split-n2').value);
        let m1 = document.getElementById('split-m1').value;
        let m2 = document.getElementById('split-m2').value;
        
        if(!m1 || !m2) return showInlineNotif('error', 'Pilih 2 metode bayar untuk Split Payment!');
        let totalSplit = v1 + v2;
        
        if(totalSplit < totalAsli) return showInlineNotif('error', 'Nominal Split KURANG dari tagihan!');
        if(v1 <= 0 || v2 <= 0) return showInlineNotif('error', 'Kedua nominal split harus diisi!');
        
        finalMetode = `${m1} (${formatRp(v1)}) & ${m2} (${formatRp(v2)})`;
        
        if(!state.isSO) {
            marginLeasing = totalSplit - totalAsli;
            totalNominal = totalSplit; 
            state.posTemp.admin_leasing = marginLeasing;
        } else {
            state.posTemp.dp = totalSplit;
            state.posTemp.sisa = Math.max(0, state.posTemp.total_akhir - totalSplit);
            state.posTemp.admin_leasing = 0;
        }
    } else {
        state.posTemp.admin_leasing = 0;
    }

    let btn = document.getElementById('btn-checkout'); btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> MEMPROSES...'; btn.disabled = true; 
    
    // VALIDASI FINAL: Cek stok aktual di keranjang sebelum lempar ke API
    if(!state.isSO) {
        for(let k of state.keranjangPOS) {
            let cekPrd = state.data.produk.find(p => p.ID_Produk === k.id_produk);
            if(!cekPrd || parseFloat(cekPrd.Stok_Saat_Ini) < k.qty) {
                showInlineNotif('error', `Gagal! Stok ${k.nama} tidak mencukupi / sudah terjual.`);
                btn.innerHTML = '<i class="fa-solid fa-check-circle mr-2"></i> BAYAR SEKARANG'; btn.disabled = false;
                return;
            }
        }
    }

    let payload = { keranjang: state.keranjangPOS, subtotal: state.posTemp.subtotal, diskon: state.posTemp.diskon, pajak: state.posTemp.pajak, total_akhir: totalNominal, metode: finalMetode, id_pelanggan: plgId, kasir: kasirTransaksi, is_so: state.isSO, dp: state.posTemp.dp, sisa: state.posTemp.sisa, cabang: state.cabang }; 
    
    let res = await requestAPIWithAuth('prosesTransaksiPOS', payload);
    if(res.status) { 
        showInlineNotif('success', `Berhasil! Nota: ${res.invoice}`); lastInvoice = res.invoice; lastTotal = totalNominal; 
        
        window.lastPrintedItems = JSON.parse(JSON.stringify(state.keranjangPOS));
        window.lastPrintedTemp = JSON.parse(JSON.stringify(state.posTemp));
        window.lastPrintedMetode = finalMetode;
        window.lastPrintedSO = state.isSO;

        let now = new Date(); let localTime = new Date(now.getTime() - (now.getTimezoneOffset() * 60000)).toISOString().substring(0, 19).replace('T', ' '); 
        
        state.data.penjualan.push({ ID_Invoice: res.invoice, Waktu: localTime, ID_Pelanggan: plgId || "UMUM", Subtotal: state.posTemp.subtotal, Diskon: state.posTemp.diskon, Pajak: state.posTemp.pajak, Total_Akhir: totalNominal, Metode_Pembayaran: finalMetode, Status: state.isSO ? 'SO/PESANAN' : 'LUNAS', Kasir: kasirTransaksi, Cabang: state.cabang, DP: state.posTemp.dp, Sisa_Tagihan: state.posTemp.sisa }); 
        
        state.keranjangPOS.forEach(k => {
            state.data.penjualan_detail.push({
                ID_Detail: "DET" + Math.floor(Math.random() * 100000), ID_Invoice: res.invoice, ID_Produk: k.id_produk,
                Harga_Satuan: k.harga, Qty: k.qty, Total_Harga: k.total, Cabang: state.cabang
            });
        });

        // Potong stok lokal agar tidak bisa di-scan lagi
        if(!state.isSO) { 
            state.keranjangPOS.forEach(k => { 
                let idx = state.data.produk.findIndex(p => p.ID_Produk === k.id_produk); 
                if(idx > -1) state.data.produk[idx].Stok_Saat_Ini = parseFloat(state.data.produk[idx].Stok_Saat_Ini) - k.qty; 
            }); 
        } 
        
        state.keranjangPOS = []; 
        renderKeranjangPOS();

        document.getElementById('area-bayar').classList.add('hidden'); document.getElementById('area-setelah-bayar').classList.replace('hidden','flex'); 
        btn.innerHTML = '<i class="fa-solid fa-check-circle mr-2"></i> BAYAR SEKARANG'; btn.disabled = false; 
        
        // PERBAIKAN: Beri jeda 3 detik ke Google Sheets sebelum menarik data terbaru (mode silent tanpa popup blocking)
        setTimeout(() => { syncDataLiveBackground(true); }, 3000); 

        jalankanCetakStruk(res.invoice, totalNominal); 
    } else { 
        showInlineNotif('error', res.msg); 
        btn.innerHTML = '<i class="fa-solid fa-check-circle mr-2"></i> BAYAR SEKARANG'; btn.disabled = false; 
    } 
}

async function jalankanCetakStruk(invoice, totAkhir) { 
  let itemsPrint = window.lastPrintedItems || [];
  let tempPrint = window.lastPrintedTemp || {};
  let metodePrint = window.lastPrintedMetode || "Tunai";
  let soPrint = window.lastPrintedSO || false;

  let subtotalPrint = tempPrint.subtotal || 0; 
  let diskonPrint = tempPrint.diskon || 0;
  let pajakPrint = tempPrint.pajak || 0;
  let kasirPrint = tempPrint.kasir_cetak || state.user; // AMBIL NAMA KASIR + SALES
  
  let namaToko = localStorage.getItem('sanstech_nama_toko') || "BLANGKON ERP"; 
  if(state.cabang && String(state.cabang).toUpperCase() !== 'PUSAT') {
      if(namaToko.toUpperCase().includes('PUSAT')) { namaToko = namaToko.replace(/PUSAT/i, state.cabang.toUpperCase()); } 
      else { namaToko = namaToko + " " + state.cabang.toUpperCase(); }
  }
  let headerToko = localStorage.getItem('sanstech_struk_header') || ""; 
  let footerToko = localStorage.getItem('sanstech_struk_footer') || "Terima Kasih"; 
  
  let namaPelangganPrint = document.getElementById('pos-plg-label') ? document.getElementById('pos-plg-label').innerText : "UMUM";

  if (btCharacteristic) {
      // 1. RANGKAI 1 STRUK UNTUK BLUETOOTH
      let strukSingle = `\n${namaToko}\n`;
      if (headerToko) strukSingle += `${headerToko}\n`;
      strukSingle += `--------------------------------\nINV: ${invoice}\nTgl: ${new Date().toLocaleString('id-ID')}\nKasir/Sales: ${kasirPrint}\nPlg: ${namaPelangganPrint}\n--------------------------------\n`;
      
      itemsPrint.forEach(i => { 
          strukSingle += `${i.nama}\n`;
          let detailK = "";
          if (i.barcode && i.barcode !== '-') detailK += `IMEI: ${i.barcode} `;
          if (i.warna && i.warna !== '-') detailK += `(${i.warna})`;
          if (detailK !== "") strukSingle += `${detailK}\n`;
          strukSingle += `${i.qty}x ${i.harga} = ${i.total}\n`; 
      });
      
      strukSingle += `--------------------------------\nSubtotal: ${formatRp(subtotalPrint)}\n`;
      if(diskonPrint > 0) strukSingle += `Diskon: -${formatRp(diskonPrint)}\n`;
      if(pajakPrint > 0) strukSingle += `Pajak PPN: +${formatRp(pajakPrint)}\n`;
      if(tempPrint.admin_leasing > 0) strukSingle += `DP (Uang Muka): +${formatRp(tempPrint.admin_leasing)}\n`;
      strukSingle += `TOTAL: ${formatRp(totAkhir)}\nBayar: ${metodePrint}\n`;
      if(soPrint) { strukSingle += `DP Masuk: ${formatRp(tempPrint.dp)}\nSISA HUTANG: ${formatRp(tempPrint.sisa)}\n`; }
      strukSingle += `--------------------------------\n${footerToko}\n\n`;

      // 2. GANDAKAN JADI 2 COPY DENGAN GARIS POTONG
      let teksGanda = strukSingle + `\n- - - - - (Potong) - - - - -\n\n` + strukSingle + `\n\n\n`;

      let hasil = await cetakStrukBluetooth(teksGanda);
      if(hasil) showInlineNotif('success', 'Struk (2 Copy) Tercetak via Bluetooth!');
      return; 
  }

  // 1. RANGKAI 1 STRUK UNTUK PRINTER KASIR (A4 / THERMAL USB)
  let iframe = document.getElementById('print-iframe'); 
  let doc = iframe.contentWindow.document; 
  let title = soPrint ? "NOTA PRE-ORDER (PO)" : "Struk Pembayaran"; 
  let alamatToko = localStorage.getItem('sanstech_alamat_toko') || "Sistem ERP Distributor"; 
  
  let htmlSingle = `<div style="text-align:center;"><b style="font-size:14px;">${namaToko}</b><br>${alamatToko}`; 
  if(headerToko) htmlSingle += `<br>${headerToko}`; 
  htmlSingle += `<br><br><b>${title}</b><br><div class="garis"></div></div>`;
  htmlSingle += `<div>No: ${invoice}<br>Tgl: ${new Date().toLocaleString('id-ID')}<br>Kasir/Sales: ${kasirPrint}<br>Plg: ${namaPelangganPrint}<br></div>`;
  htmlSingle += `<div class="garis"></div><table style="width:100%; border-collapse:collapse;">`; 
  
  itemsPrint.forEach(i => { 
      htmlSingle += `<tr><td colspan="3" style="padding-top:4px;"><b>${i.nama}</b></td></tr>`;
      let detailK = "";
      if (i.barcode && i.barcode !== '-') detailK += `IMEI: ${i.barcode} `;
      if (i.warna && i.warna !== '-') detailK += `(${i.warna})`;
      if (detailK !== "") {
          htmlSingle += `<tr><td colspan="3" style="font-size:9px; color:#555; padding-bottom:2px;">${detailK}</td></tr>`;
      }
      htmlSingle += `<tr><td>${i.qty}x</td><td>${i.harga.toLocaleString('id-ID')}</td><td style="text-align:right;">${i.total.toLocaleString('id-ID')}</td></tr>`; 
  }); 
  
  htmlSingle += `</table><div class="garis"></div><div style="text-align:right;">Subtotal: ${formatRp(subtotalPrint)}<br>`;
  if(diskonPrint > 0) htmlSingle += `Diskon: -${formatRp(diskonPrint)}<br>`;
  if(pajakPrint > 0) htmlSingle += `Pajak PPN: +${formatRp(pajakPrint)}<br>`;
  if(tempPrint.admin_leasing > 0) htmlSingle += `DP (Uang Muka): +${formatRp(tempPrint.admin_leasing)}<br>`;
  
  htmlSingle += `<b>TOTAL: ${formatRp(totAkhir)}</b><br>Bayar: ${metodePrint}<br>`;
  if(soPrint) { htmlSingle += `DP Masuk: ${formatRp(tempPrint.dp)}<br><b>SISA TAGIHAN: ${formatRp(tempPrint.sisa)}</b><br>`; }
  htmlSingle += `</div><div class="garis"></div><div style="text-align:center; margin-top:10px;">${footerToko}</div>`; 

  // 2. GANDAKAN JADI 2 COPY DENGAN GARIS POTONG
  let htmlLengkap = `<html><head><style>@page{margin:0;} body{font-family:monospace; color:black; font-size:11px; width:58mm; padding:2mm; margin:0;} .garis{border-bottom: 1px dashed black; margin: 4px 0;} .potong{text-align:center; border-top: 1px dashed #000; border-bottom: 1px dashed #000; margin: 20px 0; padding: 5px 0; font-size: 9px; letter-spacing: 1px;}</style></head><body>`;
  htmlLengkap += htmlSingle; // Copy 1
  htmlLengkap += `<div class="potong">- - - - POTONG DI SINI - - - -</div>`;
  htmlLengkap += htmlSingle; // Copy 2
  htmlLengkap += `</body></html>`;

  doc.open(); doc.write(htmlLengkap); doc.close(); 
  setTimeout(() => { iframe.contentWindow.focus(); iframe.contentWindow.print(); }, 500); 
}
// ====================================================================
// VIEW & FUNGSI: PENJUALAN / SO
// ====================================================================
function viewPenjualan() { 
    let savedCabang = JSON.parse(localStorage.getItem('sanstech_list-gudang') || '["Pusat"]'); 
    if(!savedCabang.includes("Pusat")) savedCabang.unshift("Pusat");
    
    let filterCabangHtml = '';
    let allowAllCabPj = canViewAllStock();
    if(allowAllCabPj) {
        filterCabangHtml = `<select id="pj-filter-cabang" onchange="filterRiwayat(); renderTabelSO();" class="border border-slate-200 p-2 rounded-lg text-xs font-bold outline-none focus:border-blue-500 bg-white shadow-sm"><option value="SEMUA">Semua Cabang</option>`;
        savedCabang.forEach(c => { filterCabangHtml += `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`; });
        filterCabangHtml += `</select>`;
    } else {
        filterCabangHtml = `<input type="hidden" id="pj-filter-cabang" value="${escapeHtml(state.cabang)}">`;
    }

    return ` 
<div class="bg-white p-5 md:p-6 rounded-2xl shadow-sm border border-slate-100 flex flex-col h-full relative"> 
    <div class="flex flex-col md:flex-row justify-between items-start md:items-center mb-5 gap-4">
        <div>
            <h3 class="font-extrabold text-lg text-slate-900 flex items-center gap-2"><i class="fa-solid fa-bag-shopping text-emerald-600"></i> Manajemen & Tracking Penjualan</h3>
            <p class="text-[11px] font-semibold text-slate-400 mt-0.5">Tipe barang, IMEI & warna langsung terlihat di tabel — lacak penjualan tanpa perlu buka invoice satu per satu.</p>
        </div>
        <div class="flex items-center gap-2">
            ${filterCabangHtml}
            <button onclick="exportDataCSV('penjualan')" class="bg-emerald-50 text-emerald-600 hover:bg-emerald-500 hover:text-white font-bold px-4 py-2 rounded-xl shadow-sm transition text-xs flex items-center"><i class="fa-solid fa-file-excel mr-2"></i> Export Data</button>
        </div>
    </div>
    <div class="flex gap-4 border-b-2 border-slate-200 mb-5 font-bold text-sm overflow-x-auto"><div class="tab-custom active" id="tab-pj-riwayat" onclick="gantiTabPenjualan('riwayat')"><i class="fa-solid fa-list-check mr-1.5"></i>Tracking & Riwayat Transaksi</div><div class="tab-custom" id="tab-pj-so" onclick="gantiTabPenjualan('so')"><i class="fa-solid fa-clock mr-1.5"></i>Pre-Order Pelanggan (SO)</div></div> 
    
    <div id="konten-pj-riwayat" class="flex-1 flex flex-col">
        <div class="bg-slate-50 p-4 rounded-2xl border border-slate-200 mb-4 flex flex-wrap gap-3 items-end">
            <div><label class="text-[10px] font-extrabold text-slate-500 uppercase tracking-wider">Dari Tanggal</label><br><input type="date" id="filter-start" onchange="filterRiwayat()" class="border border-slate-300 p-2.5 rounded-xl mt-1 font-bold text-xs outline-none bg-white focus:border-blue-500"></div>
            <div><label class="text-[10px] font-extrabold text-slate-500 uppercase tracking-wider">Sampai Tanggal</label><br><input type="date" id="filter-end" onchange="filterRiwayat()" class="border border-slate-300 p-2.5 rounded-xl mt-1 font-bold text-xs outline-none bg-white focus:border-blue-500"></div>
            <button onclick="filterRiwayat()" class="bg-gradient-to-r from-blue-600 to-indigo-600 hover:opacity-95 transition text-white px-5 py-2.5 rounded-xl font-extrabold text-xs shadow-md"><i class="fa-solid fa-filter mr-1.5"></i>Filter</button>
            
            <!-- TRACKING CEPAT TIPE / IMEI / INVOICE / PELANGGAN -->
            <div class="flex-1 min-w-[230px]">
                <label class="text-[10px] font-extrabold text-blue-600 uppercase tracking-wider"><i class="fa-solid fa-magnifying-glass mr-1"></i>Tracking Cepat Tipe / IMEI / Invoice (Abaikan Tanggal)</label><br>
                <input type="text" id="filter-search-pj" onkeyup="filterRiwayat()" placeholder="Ketik Tipe HP (cth: iPhone 13), IMEI, Warna, No. INV, Pelanggan, Sales..." class="w-full border-2 border-blue-200 p-2.5 rounded-xl mt-1 font-bold text-xs outline-none bg-white focus:border-blue-600 shadow-sm">
            </div>
        </div>

        <!-- BAR REKAP TRACKING PENJUALAN REAL-TIME -->
        <div class="grid grid-cols-3 gap-3 mb-4">
            <div class="bg-blue-50/70 border border-blue-100 px-4 py-2.5 rounded-xl flex items-center justify-between">
                <span class="text-[10px] font-extrabold text-blue-600 uppercase">Total Nota</span>
                <span id="pj-stat-nota" class="font-extrabold text-sm md:text-base text-blue-900 font-mono">0</span>
            </div>
            <div class="bg-indigo-50/70 border border-indigo-100 px-4 py-2.5 rounded-xl flex items-center justify-between">
                <span class="text-[10px] font-extrabold text-indigo-600 uppercase">Unit Terjual</span>
                <span id="pj-stat-unit" class="font-extrabold text-sm md:text-base text-indigo-900 font-mono">0 Unit</span>
            </div>
            <div class="bg-emerald-50/70 border border-emerald-100 px-4 py-2.5 rounded-xl flex items-center justify-between">
                <span class="text-[10px] font-extrabold text-emerald-600 uppercase">Total Omset</span>
                <span id="pj-stat-omset" class="font-extrabold text-sm md:text-base text-emerald-700 font-mono truncate ml-2">Rp 0</span>
            </div>
        </div>

        <div class="flex-1 overflow-auto rounded-2xl border border-slate-200 bg-white">
            <table class="w-full text-left min-w-[980px]">
                <thead class="bg-slate-100 text-[10px] text-slate-500 font-black uppercase tracking-wider sticky top-0 shadow-sm z-10">
                    <tr>
                        <th class="p-3.5 pl-5">Invoice & Cabang</th>
                        <th class="p-3.5">Barang / Tipe, IMEI & Warna</th>
                        <th class="p-3.5">Waktu & Customer</th>
                        <th class="p-3.5">Metode / Kasir</th>
                        <th class="p-3.5">Total Akhir</th>
                        <th class="p-3.5">Status</th>
                        <th class="p-3.5 pr-5 text-center">Aksi</th>
                    </tr>
                </thead>
                <tbody id="tabel-riwayat-body" class="divide-y divide-slate-100 text-sm font-bold text-slate-700"></tbody>
            </table>
        </div>
    </div> 
    
    <div id="konten-pj-so" class="hidden flex-1 flex flex-col"><div class="bg-orange-50 text-orange-800 p-4 rounded-xl mb-5 text-xs font-bold border border-orange-200">Menampilkan seluruh transaksi Kasir yang ditandai sebagai <b>Pre-Order Pelanggan (SO)</b>. Stok fisik belum dipotong.</div><div class="flex-1 overflow-auto rounded-2xl border border-slate-200 bg-white"><table class="w-full text-left min-w-[960px]"><thead class="bg-slate-100 text-[10px] text-slate-500 font-black uppercase tracking-wider sticky top-0 shadow-sm z-10"><tr><th class="p-4 pl-6">Invoice SO</th><th class="p-4">Barang / Tipe & IMEI</th><th class="p-4">Waktu & Customer</th><th class="p-4">Detail Pembayaran</th><th class="p-4">Status</th><th class="p-4 pr-6 text-center">Aksi</th></tr></thead><tbody id="tabel-so-body" class="divide-y divide-slate-100 text-sm font-bold text-slate-700"></tbody></table></div></div> 
    
    <!-- MODAL PELUNASAN SO -->
    <div id="modal-lunas-so" class="fixed inset-0 bg-black/60 z-[105] hidden items-center justify-center p-5">
       <div class="bg-white p-6 rounded-2xl w-full max-w-sm shadow-2xl flex flex-col text-center">
         <div class="text-4xl mb-4 text-emerald-500"><i class="fa-solid fa-hand-holding-dollar"></i></div>
         <h3 class="font-black text-xl mb-2 text-slate-800">Pelunasan Pre-Order</h3>
         <p class="text-sm text-slate-500 mb-2">Invoice: <span id="lunas-inv" class="font-bold text-blue-600"></span></p>
         <div class="bg-red-50 p-4 rounded-xl mb-4">
             <p class="text-[10px] font-bold text-red-500 uppercase">Sisa Tagihan Konsumen</p>
             <p class="text-2xl font-black text-red-600" id="lunas-sisa-rp">Rp 0</p>
         </div>
         <p class="text-[10px] font-bold text-slate-400 mb-2 uppercase">Metode Pembayaran Sisa</p>
         <select id="lunas-metode" class="w-full border border-slate-200 p-3 rounded-xl mb-6 bg-slate-50 font-bold text-sm outline-none focus:border-emerald-500"></select>
         <input type="hidden" id="lunas-sisa-val">
         <div class="flex gap-2">
            <button onclick="document.getElementById('modal-lunas-so').classList.replace('flex','hidden')" class="w-1/2 py-2.5 rounded-xl font-bold bg-slate-100 text-slate-600 hover:bg-slate-200 transition">Batal</button>
            <button onclick="eksekusiSelesaiSO()" id="btn-submit-lunas" class="w-1/2 py-2.5 rounded-xl font-bold bg-emerald-500 text-white shadow-md hover:bg-emerald-600 transition">Lunas & Ambil</button>
         </div>
       </div>
    </div>
</div> `; 
}

function gantiTabPenjualan(tab) { document.getElementById('konten-pj-riwayat').classList.add('hidden'); document.getElementById('konten-pj-so').classList.add('hidden'); document.getElementById('tab-pj-riwayat').className = "tab-custom"; document.getElementById('tab-pj-so').className = "tab-custom"; document.getElementById(`konten-pj-${tab}`).classList.remove('hidden'); document.getElementById(`tab-pj-${tab}`).className = "tab-custom active"; if(tab === 'so') renderTabelSO(); }

function filterPenjualanUI() { 
    let d = new Date(); 
    let localToday = new Date(d.getTime() - (d.getTimezoneOffset() * 60000)).toISOString().split('T')[0];
    let firstOfMonth = localToday.substring(0, 8) + '01';
    if(document.getElementById('filter-start')) document.getElementById('filter-start').value = firstOfMonth; 
    if(document.getElementById('filter-end')) document.getElementById('filter-end').value = localToday; 
    filterRiwayat();
    renderTabelSO();
}

function filterRiwayat() { 
    let dNow = new Date();
    let localToday = new Date(dNow.getTime() - (dNow.getTimezoneOffset() * 60000)).toISOString().split('T')[0];
    let firstOfMonth = localToday.substring(0, 8) + '01';
    let elStart = document.getElementById('filter-start');
    let elEnd = document.getElementById('filter-end');
    if (elStart && !elStart.value) elStart.value = firstOfMonth;
    if (elEnd && !elEnd.value) elEnd.value = localToday;

    let start = new Date((elStart ? elStart.value : firstOfMonth) + "T00:00:00"); 
    let end = new Date((elEnd ? elEnd.value : localToday) + "T23:59:59"); 
    
    let searchVal = "";
    let searchEl = document.getElementById('filter-search-pj');
    if(searchEl) searchVal = searchEl.value.toLowerCase().trim();

    let fCabEl = document.getElementById('pj-filter-cabang');
    let fCab = fCabEl ? fCabEl.value.toUpperCase().trim() : 'SEMUA';
    let allowAllCabPj = canViewAllStock();
    let myCab = String(state.cabang).toUpperCase().trim();

    let fData = (state.data.penjualan || []).filter(t => { 
        let pCabang = String(t.Cabang || 'Pusat').toUpperCase().trim();
        if (!allowAllCabPj && pCabang !== myCab) return false;
        if (allowAllCabPj && fCab !== 'SEMUA' && pCabang !== fCab) return false;

        if(searchVal) {
            // TRACKING LANGSUNG: Cocokkan Invoice, Pelanggan, Sales/Kasir, Tipe Produk, IMEI, Warna, Kategori
            let namaPlg = getNamaPelanggan(t.ID_Pelanggan).toLowerCase();
            let matchHeader = String(t.ID_Invoice).toLowerCase().includes(searchVal) ||
                              String(t.ID_Pelanggan).toLowerCase().includes(searchVal) ||
                              namaPlg.includes(searchVal) ||
                              String(t.Kasir || '').toLowerCase().includes(searchVal) ||
                              String(t.Metode_Pembayaran || '').toLowerCase().includes(searchVal);
            if (matchHeader) return true;

            let items = getItemsSummaryForInvoice(t.ID_Invoice);
            return items.some(it =>
                it.nama.toLowerCase().includes(searchVal) ||
                it.barcode.toLowerCase().includes(searchVal) ||
                it.warna.toLowerCase().includes(searchVal) ||
                it.kategori.toLowerCase().includes(searchVal) ||
                String(it.id_produk || '').toLowerCase().includes(searchVal)
            );
        } else {
            let d = parseTanggalLokal(t.Waktu);
            return d >= start && d <= end; 
        }
    }); 
    renderRiwayatTabel(fData); 
}
function renderRiwayatTabel(data) { 
    let html = ""; 
    let statNota = 0;
    let statUnit = 0;
    let statOmset = 0;
    let visibleRows = (data || []).filter(t => t && t.Status !== 'SO/PESANAN' && t.Status !== 'PESANAN');

    if(visibleRows.length === 0) { 
        html = `<tr><td colspan="7" class="p-10 text-center text-slate-400 font-bold">Tidak ada transaksi pada filter/tracking ini.</td></tr>`; 
    } else { 
        visibleRows.slice().reverse().forEach(t => { 
            let isRetur = t.Status === 'RETUR';
            let color = isRetur ? 'bg-orange-100 text-orange-700 border border-orange-200' : 'bg-emerald-100 text-emerald-700 border border-emerald-200'; 
            let tCabang = String(t.Cabang || 'Pusat');
            let labelPlg = getNamaPelanggan(t.ID_Pelanggan);
            let items = getItemsSummaryForInvoice(t.ID_Invoice);

            if (!isRetur) {
                statNota += 1;
                statOmset += parseFloat(t.Total_Akhir || 0);
                items.forEach(it => { statUnit += (parseFloat(it.qty) || 0); });
            }

            // LANGSUNG MUNCUL TIPE BARANG, IMEI, & WARNA TANPA KLIK INVOICE
            let itemsHtml = "";
            if (items.length === 0) {
                itemsHtml = `<span class="text-[11px] text-slate-400 italic">Detail produk belum tersinkron...</span>`;
            } else {
                itemsHtml = `<div class="space-y-1.5">`;
                items.forEach(it => {
                    let badgeImei = it.barcode ? `<span class="text-[10px] bg-indigo-50 text-indigo-700 border border-indigo-100 px-1.5 py-0.5 rounded font-mono font-bold"><i class="fa-solid fa-barcode mr-1 text-[9px]"></i>${escapeHtml(it.barcode)}</span>` : '';
                    let badgeWarna = it.warna ? `<span class="text-[10px] bg-amber-50 text-amber-700 border border-amber-200 px-1.5 py-0.5 rounded font-bold"><i class="fa-solid fa-palette mr-1 text-[9px]"></i>${escapeHtml(it.warna)}</span>` : '';
                    itemsHtml += `<div class="bg-slate-50/90 border border-slate-200/80 rounded-xl px-2.5 py-1.5">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-xs font-extrabold text-slate-800 leading-snug">${escapeHtml(it.nama)}</span>
                            <span class="text-[10px] font-black bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded-md shrink-0 font-mono">${it.qty}x</span>
                        </div>
                        ${(badgeImei || badgeWarna) ? `<div class="flex flex-wrap gap-1 mt-1">${badgeImei}${badgeWarna}</div>` : ''}
                    </div>`;
                });
                itemsHtml += `</div>`;
            }

            html += `<tr class="hover:bg-blue-50/30 transition align-top">
                <td class="p-3.5 pl-5">
                    <p onclick="lihatDetailInvoice('${escapeJsStr(t.ID_Invoice)}')" class="text-xs text-blue-600 font-black font-mono cursor-pointer hover:underline" title="Klik lihat detail & modal">#${escapeHtml(t.ID_Invoice)}</p>
                    <span class="text-[9px] bg-blue-50 text-blue-600 px-2 py-0.5 rounded-md border border-blue-100 uppercase mt-1.5 inline-block font-extrabold"><i class="fa-solid fa-store mr-1"></i>${escapeHtml(tCabang)}</span>
                </td>
                <td class="p-3.5 min-w-[260px] max-w-[360px]">${itemsHtml}</td>
                <td class="p-3.5"><p class="text-[10px] text-slate-400 font-bold font-mono">${String(t.Waktu).substring(0,16)}</p><p class="text-xs font-extrabold text-slate-700 mt-0.5">${escapeHtml(labelPlg)}</p></td>
                <td class="p-3.5"><p class="text-xs font-extrabold text-slate-800">${escapeHtml(t.Metode_Pembayaran)}</p><p class="text-[10px] text-slate-400 mt-0.5">By: ${escapeHtml(t.Kasir)}</p></td>
                <td class="p-3.5 text-emerald-600 font-black font-mono whitespace-nowrap">${formatRp(t.Total_Akhir)}</td>
                <td class="p-3.5"><span class="${color} px-2.5 py-1 rounded-lg text-[10px] font-extrabold uppercase inline-block">${escapeHtml(t.Status)}</span></td>
                <td class="p-3.5 pr-5 text-center whitespace-nowrap">
                    <div class="inline-flex items-center gap-1.5">
                        <button onclick="lihatDetailInvoice('${escapeJsStr(t.ID_Invoice)}')" class="w-8 h-8 rounded-lg bg-blue-50 hover:bg-blue-600 text-blue-600 hover:text-white border border-blue-100 transition inline-flex items-center justify-center" title="Lihat Detail Invoice"><i class="fa-solid fa-eye text-xs"></i></button>
                        <button onclick="cetakInvoiceRiwayat('${escapeJsStr(t.ID_Invoice)}')" class="w-8 h-8 rounded-lg bg-slate-100 hover:bg-slate-800 text-slate-600 hover:text-white border border-slate-200 transition inline-flex items-center justify-center" title="Cetak Struk"><i class="fa-solid fa-print text-xs"></i></button>
                        ${isAdminOrAbove() ? `<button onclick="tanyaRetur('${escapeJsStr(t.ID_Invoice)}')" class="w-8 h-8 rounded-lg bg-orange-50 hover:bg-orange-500 text-orange-500 hover:text-white border border-orange-100 transition inline-flex items-center justify-center" title="Retur"><i class="fa-solid fa-rotate-left text-xs"></i></button>` : ''}
                    </div>
                </td>
            </tr>`; 
        }); 
    } 
    let el = document.getElementById('tabel-riwayat-body'); 
    if(el) el.innerHTML = html; 
    let elN = document.getElementById('pj-stat-nota'); if(elN) elN.innerText = statNota;
    let elU = document.getElementById('pj-stat-unit'); if(elU) elU.innerText = statUnit + ' Unit';
    let elO = document.getElementById('pj-stat-omset'); if(elO) elO.innerText = formatRp(statOmset);
}
function lihatDetailInvoice(inv) { 
    let trx = state.data.penjualan.find(t => t.ID_Invoice === inv);
    let det = state.data.penjualan_detail ? state.data.penjualan_detail.filter(d => d.ID_Invoice === inv) : []; 
    let isAdmin = isAdminOrAbove();
    
    let html = `<div class="mb-4 text-xs flex justify-between bg-slate-50 p-3 rounded-lg border border-slate-200">
        <div><p class="text-slate-500 font-bold">Pelanggan:</p><p class="font-black text-blue-600">${trx ? escapeHtml(getNamaPelanggan(trx.ID_Pelanggan)) : '-'}</p></div>
        <div class="text-right"><p class="text-slate-500 font-bold">Kasir / Sales:</p><p class="font-black text-slate-800 uppercase">${trx ? escapeHtml(trx.Kasir) : '-'}</p></div>
    </div>`;
    
    html += `<table class="w-full text-left text-sm mb-4"><tr class="border-b text-slate-500 text-xs uppercase"><th class="py-2">Item Produk</th><th class="text-center">Qty</th><th class="text-right">Total Harga</th></tr>`; 
    
    let totalModalNota = 0;

    if(det.length === 0) { 
        html += `<tr><td colspan="3" class="py-4 text-center text-slate-400 font-bold">Data kosong / sinkronisasi...</td></tr>`; 
    } else { 
        det.forEach(d => { 
            let prd = state.data.produk.find(p => String(p.ID_Produk) === String(d.ID_Produk)); 
            let nm = prd ? prd.Nama_Produk : d.ID_Produk; 
            let hrgBeli = prd ? parseFloat(prd.Harga_Beli || 0) : 0;
            let qtyItem = parseFloat(d.Qty || 0);
            totalModalNota += (hrgBeli * qtyItem);
            
            let detailK = "";
            if (prd && prd.Barcode && prd.Barcode !== '-') detailK += `IMEI: ${prd.Barcode} `;
            if (prd && prd.Warna && prd.Warna !== '-') detailK += `(${prd.Warna})`;
            let infoDetail = detailK !== "" ? `<p class="text-[10px] text-slate-500 font-mono mt-1">${detailK}</p>` : "";

            // TAMPILKAN MODAL & TOMBOL UBAH MODAL KHUSUS ADMIN / SUPERADMIN
            let infoModal = "";
            if (isAdmin && prd) {
                infoModal = `<div id="wrap-modal-${prd.ID_Produk}" class="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <span class="text-[10px] bg-amber-50 text-amber-700 px-2 py-0.5 rounded border border-amber-200 font-bold">Modal: ${formatRp(hrgBeli)}</span>
                    <button onclick="bukaEditModalInline('${prd.ID_Produk}', ${hrgBeli}, '${inv}')" class="text-[10px] bg-blue-50 text-blue-600 hover:bg-blue-600 hover:text-white px-2 py-0.5 rounded border border-blue-200 font-bold transition"><i class="fa-solid fa-pen mr-1"></i>Ubah Modal</button>
                </div>`;
            }

            html += `<tr class="border-b">
                <td class="py-2 align-top">
                    <p class="font-bold text-slate-700">${nm}</p>
                    ${infoDetail}
                    ${infoModal}
                </td>
                <td class="font-black text-center align-top py-2">${d.Qty}</td>
                <td class="text-right font-bold text-blue-600 align-top py-2">${formatRp(d.Total_Harga)}</td>
            </tr>`; 
        }); 
    } 
    html += `</table>`; 
    
    if(trx) {
        let sub = parseFloat(trx.Subtotal || trx.Total_Akhir);
        let diskon = parseFloat(trx.Diskon || 0);
        let pajak = parseFloat(trx.Pajak || 0);
        let tot = parseFloat(trx.Total_Akhir);
        let hitungDP = tot - (sub - diskon + pajak); 
        let labaNota = (sub - diskon) - totalModalNota;

        html += `<div class="bg-slate-100 p-3 rounded-lg mb-4 text-xs font-bold text-slate-600 text-right space-y-1">
            <div class="flex justify-between"><span>Subtotal:</span><span>${formatRp(sub)}</span></div>`;
        if(diskon > 0) html += `<div class="flex justify-between text-orange-500"><span>Diskon:</span><span>-${formatRp(diskon)}</span></div>`;
        if(pajak > 0) html += `<div class="flex justify-between text-red-500"><span>Pajak PPN:</span><span>+${formatRp(pajak)}</span></div>`;
        if(hitungDP > 0) html += `<div class="flex justify-between text-blue-600"><span>DP (Uang Muka):</span><span>+${formatRp(hitungDP)}</span></div>`;
        
        if (String(trx.Status).includes('SO')) {
            let dp = parseFloat(trx.DP || 0);
            let sisa = parseFloat(trx.Sisa_Tagihan || 0);
            html += `<div class="flex justify-between text-emerald-600 mt-2 border-t border-slate-200 pt-1"><span>DP Masuk:</span><span>${formatRp(dp)}</span></div>`;
            html += `<div class="flex justify-between text-red-600"><span>Sisa Tagihan:</span><span>${formatRp(sisa)}</span></div>`;
        }

        // REKAP MODAL & LABA NOTA KHUSUS ADMIN / SUPERADMIN
        if (isAdmin) {
            let labaColor = labaNota >= 0 ? 'text-emerald-600' : 'text-red-600';
            html += `<div class="flex justify-between text-amber-700 border-t border-slate-200 pt-1.5 mt-1.5"><span>Total Modal (HPP):</span><span>${formatRp(totalModalNota)}</span></div>`;
            html += `<div class="flex justify-between ${labaColor} font-black"><span>Estimasi Laba:</span><span>${formatRp(labaNota)}</span></div>`;
        }

        html += `</div>`;
        html += `<div class="flex justify-between items-center bg-slate-900 text-white p-3 rounded-lg mb-4">
            <span class="text-xs font-bold uppercase tracking-wider">Total Akhir</span>
            <span class="font-black text-emerald-400 text-xl">${formatRp(tot)}</span>
        </div>`;
    }
    
    html += `<button onclick="cetakInvoiceRiwayat('${inv}')" class="w-full bg-blue-600 hover:bg-blue-700 text-white font-black py-3 rounded-xl shadow-md transition flex items-center justify-center gap-2"><i class="fa-solid fa-print"></i> Cetak / Download PDF</button>`;
    
    document.getElementById('detail-inv-title').innerText = "INVOICE #" + inv; 
    document.getElementById('detail-inv-body').innerHTML = html; 
    document.getElementById('modal-detail-inv').classList.replace('hidden','flex'); 
}

function bukaEditModalInline(idPrd, hrgLama, inv) {
    let wrap = document.getElementById('wrap-modal-' + idPrd);
    if (!wrap) return;
    let formatted = hrgLama ? parseInt(hrgLama, 10).toLocaleString('id-ID') : '0';
    wrap.innerHTML = `
        <input type="text" inputmode="numeric" id="in-mdl-baru-${idPrd}" value="${formatted}" onkeyup="formatInputRibuan(this)" class="w-28 border border-blue-400 p-1 rounded text-xs font-black text-slate-800 bg-white outline-none shadow-inner">
        <button onclick="simpanModalInline('${idPrd}', '${inv}')" id="btn-sv-mdl-${idPrd}" class="bg-emerald-500 hover:bg-emerald-600 text-white px-2.5 py-1 rounded text-[10px] font-bold shadow transition">Simpan</button>
        <button onclick="lihatDetailInvoice('${inv}')" class="bg-slate-200 hover:bg-slate-300 text-slate-600 px-2 py-1 rounded text-[10px] font-bold transition">Batal</button>
    `;
    setTimeout(() => {
        let inp = document.getElementById('in-mdl-baru-' + idPrd);
        if (inp) { inp.focus(); inp.select(); }
    }, 50);
}

async function simpanModalInline(idPrd, inv) {
    let inp = document.getElementById('in-mdl-baru-' + idPrd);
    if (!inp) return;
    let modalBaru = parseAngka(inp.value);
    let p = state.data.produk.find(x => String(x.ID_Produk) === String(idPrd));
    if (!p) return showInlineNotif('error', 'Data produk tidak ditemukan!');

    let btn = document.getElementById('btn-sv-mdl-' + idPrd);
    if (btn) { btn.innerText = '...'; btn.disabled = true; }

    let obj = {
        Barcode: p.Barcode || "",
        Nama_Produk: p.Nama_Produk || "",
        Supplier: p.Supplier || "-",
        Kategori: p.Kategori || "Umum",
        Warna: p.Warna || "",
        Harga_Beli: modalBaru,
        Harga_Jual: parseFloat(p.Harga_Jual || 0),
        Diskon: parseFloat(p.Diskon || 0),
        Stok_Saat_Ini: parseFloat(p.Stok_Saat_Ini || 0),
        Stok_Minimum: parseFloat(p.Stok_Minimum || 0),
        Satuan: p.Satuan || "Pcs",
        Cabang: p.Cabang || state.cabang
    };

    let res = await requestAPIWithAuth('crudDataMaster', {modul: 'Produk', action: 'UPDATE', key: 'ID_Produk', id: idPrd, obj: obj});
    if (res && res.status) {
        p.Harga_Beli = modalBaru;
        showInlineNotif('success', `Modal ${p.Nama_Produk} berhasil diupdate ke ${formatRp(modalBaru)}!`);
        lihatDetailInvoice(inv);
        setTimeout(() => { syncDataLiveBackground(true); }, 1500);
    } else {
        showInlineNotif('error', (res && res.msg) ? res.msg : 'Gagal mengubah modal!');
        if (btn) { btn.innerText = 'Simpan'; btn.disabled = false; }
    }
}
function cetakInvoiceRiwayat(inv) {
    let trx = state.data.penjualan.find(t => t.ID_Invoice === inv);
    if(!trx) return showInlineNotif('error', 'Data tidak ditemukan!');
    let det = state.data.penjualan_detail ? state.data.penjualan_detail.filter(d => d.ID_Invoice === inv) : [];
    let subtotalPrint = parseFloat(trx.Subtotal || trx.Total_Akhir); 
    let diskonPrint = parseFloat(trx.Diskon || 0);
    let pajakPrint = parseFloat(trx.Pajak || 0);
    let totAkhir = parseFloat(trx.Total_Akhir);
    let dpPrint = parseFloat(trx.DP || 0);
    let sisaPrint = parseFloat(trx.Sisa_Tagihan || 0);
    
    let hitungDPLeasing = totAkhir - (subtotalPrint - diskonPrint + pajakPrint);
    
    let namaToko = localStorage.getItem('sanstech_nama_toko') || "BLANGKON ERP"; 
    let trxCabang = trx.Cabang || state.cabang; 
    if(trxCabang && String(trxCabang).toUpperCase() !== 'PUSAT') {
        if(namaToko.toUpperCase().includes('PUSAT')) { namaToko = namaToko.replace(/PUSAT/i, trxCabang.toUpperCase()); } 
        else { namaToko = namaToko + " " + trxCabang.toUpperCase(); }
    }
    let headerToko = localStorage.getItem('sanstech_struk_header') || ""; 
    let footerToko = localStorage.getItem('sanstech_struk_footer') || "Terima Kasih"; 
    
    if (btCharacteristic) {
        // 1. RANGKAI 1 STRUK UNTUK BLUETOOTH
        let strukSingle = `\n${namaToko}\n`;
        if (headerToko) strukSingle += `${headerToko}\n`;
        strukSingle += `--------------------------------\nINV: ${inv}\nTgl: ${String(trx.Waktu).substring(0,16)}\nKasir/Sales: ${trx.Kasir}\nPlg: ${getNamaPelanggan(trx.ID_Pelanggan)}\n--------------------------------\n`;
        
        det.forEach(d => { 
            let prd = state.data.produk.find(p => p.ID_Produk === d.ID_Produk); 
            let nm = prd ? prd.Nama_Produk : d.ID_Produk;
            strukSingle += `${nm}\n`;
            
            let detailK = "";
            if (prd && prd.Barcode && prd.Barcode !== '-') detailK += `IMEI: ${prd.Barcode} `;
            if (prd && prd.Warna && prd.Warna !== '-') detailK += `(${prd.Warna})`;
            if (detailK !== "") strukSingle += `${detailK}\n`;

            strukSingle += `${d.Qty}x ${parseFloat(d.Harga_Satuan||0)} = ${parseFloat(d.Total_Harga||0)}\n`; 
        });
        
        strukSingle += `--------------------------------\nSubtotal: ${formatRp(subtotalPrint)}\n`;
        if(diskonPrint > 0) strukSingle += `Diskon: -${formatRp(diskonPrint)}\n`;
        if(pajakPrint > 0) strukSingle += `Pajak PPN: +${formatRp(pajakPrint)}\n`;
        if(hitungDPLeasing > 0) strukSingle += `DP (Uang Muka): +${formatRp(hitungDPLeasing)}\n`;
        strukSingle += `TOTAL: ${formatRp(totAkhir)}\nBayar: ${trx.Metode_Pembayaran}\n`;
        if(String(trx.Status).includes('SO')) { strukSingle += `DP Masuk: ${formatRp(dpPrint)}\nSISA HUTANG: ${formatRp(sisaPrint)}\n`; }
        strukSingle += `--------------------------------\n${footerToko}\n\n`;

        // 2. GANDAKAN JADI 2 COPY DENGAN GARIS POTONG
        let teksGanda = strukSingle + `\n- - - - - (Potong) - - - - -\n\n` + strukSingle + `\n\n\n`;

        cetakStrukBluetooth(teksGanda).then(hasil => { if(hasil) showInlineNotif('success', 'Struk (2 Copy) Tercetak via Bluetooth!'); });
        return; 
    }

    // 1. RANGKAI 1 STRUK UNTUK PRINTER KASIR (A4 / THERMAL USB)
    let iframe = document.getElementById('print-iframe'); 
    let doc = iframe.contentWindow.document; 
    let title = String(trx.Status).includes('SO') ? "NOTA PESANAN (SO)" : "INVOICE PEMBAYARAN"; 
    let alamatToko = localStorage.getItem('sanstech_alamat_toko') || "Sistem ERP Distributor"; 
    
    let htmlSingle = `<div style="text-align:center;"><b style="font-size:14px;">${namaToko}</b><br>${alamatToko}`; 
    if(headerToko) htmlSingle += `<br>${headerToko}`; 
    htmlSingle += `<br><br><b>${title}</b><br><div class="garis"></div></div>`;
    htmlSingle += `<div>No: ${inv}<br>Tgl: ${String(trx.Waktu).substring(0,16)}<br>Kasir/Sales: ${trx.Kasir}<br>Plg: ${getNamaPelanggan(trx.ID_Pelanggan)}<br></div>`;
    htmlSingle += `<div class="garis"></div><table style="width:100%; border-collapse:collapse;">`; 
    
    det.forEach(d => { 
        let prd = state.data.produk.find(p => p.ID_Produk === d.ID_Produk); 
        let nm = prd ? prd.Nama_Produk : d.ID_Produk;
        let harga = parseFloat(d.Harga_Satuan || 0);
        let totalRow = parseFloat(d.Total_Harga || 0);
        
        htmlSingle += `<tr><td colspan="3" style="padding-top:4px;"><b>${nm}</b></td></tr>`; 
        
        let detailK = "";
        if (prd && prd.Barcode && prd.Barcode !== '-') detailK += `IMEI: ${prd.Barcode} `;
        if (prd && prd.Warna && prd.Warna !== '-') detailK += `(${prd.Warna})`;
        if (detailK !== "") {
            htmlSingle += `<tr><td colspan="3" style="font-size:9px; color:#555; padding-bottom:2px;">${detailK}</td></tr>`;
        }

        htmlSingle += `<tr><td>${d.Qty}x</td><td>${harga.toLocaleString('id-ID')}</td><td style="text-align:right;">${totalRow.toLocaleString('id-ID')}</td></tr>`; 
    }); 
    
    htmlSingle += `</table><div class="garis"></div><div style="text-align:right;">Subtotal: ${formatRp(subtotalPrint)}<br>`;
    if(diskonPrint > 0) htmlSingle += `Diskon: -${formatRp(diskonPrint)}<br>`;
    if(pajakPrint > 0) htmlSingle += `Pajak PPN: +${formatRp(pajakPrint)}<br>`;
    if(hitungDPLeasing > 0) htmlSingle += `DP (Uang Muka): +${formatRp(hitungDPLeasing)}<br>`;
    htmlSingle += `<b>TOTAL: ${formatRp(totAkhir)}</b><br>Metode: ${trx.Metode_Pembayaran}<br>`;
    if(String(trx.Status).includes('SO')) { htmlSingle += `DP Masuk: ${formatRp(dpPrint)}<br><b>SISA TAGIHAN: ${formatRp(sisaPrint)}</b><br>`; }
    htmlSingle += `</div><div class="garis"></div><div style="text-align:center; margin-top:10px;">${footerToko}</div>`; 

    // 2. GANDAKAN JADI 2 COPY DENGAN GARIS POTONG
    let htmlLengkap = `<html><head><style>@page{margin:0;} body{font-family:monospace; color:black; font-size:11px; width:58mm; padding:2mm; margin:0;} .garis{border-bottom: 1px dashed black; margin: 4px 0;} .potong{text-align:center; border-top: 1px dashed #000; border-bottom: 1px dashed #000; margin: 20px 0; padding: 5px 0; font-size: 9px; letter-spacing: 1px;}</style></head><body>`;
    htmlLengkap += htmlSingle; // Copy 1
    htmlLengkap += `<div class="potong">- - - - POTONG DI SINI - - - -</div>`;
    htmlLengkap += htmlSingle; // Copy 2
    htmlLengkap += `</body></html>`;

    doc.open(); doc.write(htmlLengkap); doc.close(); 
    setTimeout(() => { iframe.contentWindow.focus(); iframe.contentWindow.print(); }, 500); 
}
function tanyaRetur(inv) { bukaModalConfirm("Retur Transaksi", `Yakin meretur invoice ${inv}?`, "retur", function() { eksekusiRetur(inv); }); }
async function eksekusiRetur(inv) { showInlineNotif("info", "Memproses retur..."); let res = await requestAPIWithAuth('prosesReturPenjualan', {inv: inv, user: state.user}); if(res.status) { showInlineNotif("success", res.msg); syncDataLiveBackground(); } else { showInlineNotif("error", res.msg); } }
function renderTabelSO() { 
    let html = ""; 
    
    let fCabEl = document.getElementById('pj-filter-cabang');
    let fCab = fCabEl ? fCabEl.value.toUpperCase().trim() : 'SEMUA';
    let allowAllCabPj = canViewAllStock();
    let myCab = String(state.cabang).toUpperCase().trim();

    let soData = state.data.penjualan ? state.data.penjualan.filter(t => {
        if (t.Status !== 'SO/PESANAN' && t.Status !== 'PESANAN') return false;
        let pCabang = String(t.Cabang || 'Pusat').toUpperCase().trim();
        if (!allowAllCabPj && pCabang !== myCab) return false;
        if (allowAllCabPj && fCab !== 'SEMUA' && pCabang !== fCab) return false;
        return true;
    }) : []; 
    
    if(soData.length === 0) { 
        html = `<tr><td colspan="6" class="p-8 text-center text-slate-400 font-bold">Belum ada pesanan</td></tr>`; 
    } else { 
        soData.slice().reverse().forEach(t => { 
            let dpVal = parseFloat(t.DP) || 0;
            let sisaVal = parseFloat(t.Sisa_Tagihan) || 0;
            let tCabang = String(t.Cabang || 'Pusat');
            let items = getItemsSummaryForInvoice(t.ID_Invoice);
            let itemsHtml = items.length > 0 ? items.map(it => `<div class="bg-orange-50/60 border border-orange-100 rounded-lg px-2 py-1 mb-1">
                <span class="text-xs font-extrabold text-slate-800">${escapeHtml(it.nama)}</span> <span class="text-[10px] font-black text-blue-700 font-mono">(${it.qty}x)</span>
                ${(it.barcode || it.warna) ? `<div class="text-[9px] text-slate-500 font-mono">${it.barcode ? 'IMEI: ' + escapeHtml(it.barcode) : ''}${it.warna ? ' • ' + escapeHtml(it.warna) : ''}</div>` : ''}
            </div>`).join('') : '<span class="text-xs text-slate-400">-</span>';
            
            html += `<tr class="hover:bg-slate-50 transition align-top">
                <td class="p-4 pl-6 text-slate-800 font-black">
                    <span onclick="lihatDetailInvoice('${escapeJsStr(t.ID_Invoice)}')" class="cursor-pointer text-blue-600 hover:underline font-mono">#${escapeHtml(t.ID_Invoice)}</span><br>
                    <span class="text-[9px] bg-blue-50 text-blue-600 px-1.5 py-0.5 rounded border border-blue-100 uppercase mt-1 inline-block"><i class="fa-solid fa-store mr-1"></i>${escapeHtml(tCabang)}</span>
                </td>
                <td class="p-4 min-w-[220px]">${itemsHtml}</td>
                <td class="p-4"><p class="text-[10px] text-slate-400 font-bold">${String(t.Waktu).substring(0,16)}</p><p class="text-sm text-blue-600">${escapeHtml(getNamaPelanggan(t.ID_Pelanggan))}</p></td>
                <td class="p-4">
                    <p class="text-emerald-600 font-black font-mono">${formatRp(t.Total_Akhir)}</p>
                    <p class="text-[10px] font-bold text-orange-500 mt-1">DP: ${formatRp(dpVal)} | Sisa: <span class="text-red-500">${formatRp(sisaVal)}</span></p>
                </td>
                <td class="p-4"><span class="bg-yellow-100 text-yellow-700 px-2.5 py-1 rounded-lg text-[10px] font-extrabold uppercase">BELUM DIAMBIL</span></td>
                <td class="p-4 pr-6 text-center">
                    <button onclick="bukaModalPelunasanSO('${escapeJsStr(t.ID_Invoice)}', ${sisaVal})" class="bg-emerald-500 hover:bg-emerald-600 text-white px-4 py-2 rounded-xl text-xs font-bold transition shadow border border-emerald-600"><i class="fa-solid fa-check mr-1"></i> Selesaikan</button>
                </td>
            </tr>`; 
        }); 
    } 
    let el = document.getElementById('tabel-so-body'); 
    if(el) el.innerHTML = html; 
}
function bukaModalPelunasanSO(inv, sisa) {
    document.getElementById('lunas-inv').innerText = inv;
    document.getElementById('lunas-sisa-rp').innerText = formatRp(sisa);
    document.getElementById('lunas-sisa-val').value = sisa;
    
    let savedMetode = JSON.parse(localStorage.getItem('sanstech_list-metode') || '["Tunai", "QRIS", "Transfer", "Kredit"]');
    let opsiMetode = ""; savedMetode.forEach(m => opsiMetode += `<option value="${m}">${m}</option>`);
    document.getElementById('lunas-metode').innerHTML = opsiMetode;

    document.getElementById('modal-lunas-so').classList.replace('hidden', 'flex');
}
async function eksekusiSelesaiSO() {
    let inv = document.getElementById('lunas-inv').innerText;
    let sisa = parseFloat(document.getElementById('lunas-sisa-val').value) || 0;
    let metode = document.getElementById('lunas-metode').value;
    
    let btn = document.getElementById('btn-submit-lunas');
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Proses...';
    btn.disabled = true;

    showInlineNotif('info', 'Memproses pelunasan & pengambilan barang...');
    let res = await requestAPIWithAuth('selesaikanSOPenjualan', { inv: inv, sisa_bayar: sisa, metode: metode, kasir: state.user, cabang: state.cabang });
    
    if(res.status) {
        showInlineNotif('success', res.msg);
        document.getElementById('modal-lunas-so').classList.replace('flex', 'hidden');
        syncDataLiveBackground();
        setTimeout(() => { gantiTabPenjualan('riwayat'); }, 1500);
    } else {
        showInlineNotif('error', res.msg);
    }
    
    btn.innerHTML = 'Lunas & Ambil';
    btn.disabled = false;
}

// ====================================================================
// VIEW & FUNGSI: MASTER PRODUK
// ====================================================================
function viewProduk() { 
  let savedCabang = JSON.parse(localStorage.getItem('sanstech_list-gudang') || '["Pusat"]'); 
  if(!savedCabang.includes("Pusat")) savedCabang.unshift("Pusat");
  let opsiCabangHtml = ""; savedCabang.forEach(cab => opsiCabangHtml += `<option value="${cab}">${cab}</option>`); 
  
  let listKat = JSON.parse(localStorage.getItem('sanstech_list-kat') || '["Umum"]');
  let opsiKatHtml = ""; listKat.forEach(k => opsiKatHtml += `<option value="${k}">${k}</option>`);
  
  let listSatuan = JSON.parse(localStorage.getItem('sanstech_list-satuan') || '["Pcs", "Unit"]');
  let opsiSatuanHtml = ""; listSatuan.forEach(s => opsiSatuanHtml += `<option value="${s}">${s}</option>`);
  
  let opsiSupplierHtml = `<option value="-">-- Tanpa Supplier --</option>`;
  if(state.data.supplier) { 
      state.data.supplier.forEach(s => { 
          opsiSupplierHtml += `<option value="${s.Nama_Supplier}">${s.Nama_Supplier}</option>`; 
      }); 
  }

  let filterCabangHtml = '';
  let allowAllStock = canViewAllStock();
  if(allowAllStock) {
      filterCabangHtml = `<select id="filter-cabang-produk" onchange="filterProdukUI()" class="border border-slate-200 p-2.5 rounded-lg text-xs font-bold outline-none focus:border-blue-500 bg-white shadow-sm"><option value="SEMUA">Semua Cabang (All Gudang)</option>`;
      savedCabang.forEach(c => { filterCabangHtml += `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`; });
      filterCabangHtml += `</select>`;
  } else { filterCabangHtml = `<input type="hidden" id="filter-cabang-produk" value="${escapeHtml(state.cabang)}">`; }

  // FILTER BARU: STATUS STOK (READY / TERJUAL / SEMUA)
  let filterStatusStokHtml = `<select id="filter-status-produk" onchange="filterProdukUI()" class="border border-slate-200 p-2.5 rounded-lg text-xs font-bold outline-none focus:border-blue-500 bg-white shadow-sm">
      <option value="READY">Stok Ready (>0)</option>
      <option value="TERJUAL">Sudah Terjual / Habis (0)</option>
      <option value="SEMUA">Semua Barang</option>
  </select>`;
  
  return `
  <div class="bg-white p-6 rounded-2xl shadow-sm border border-slate-100 flex flex-col h-full"> 
      <div class="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 gap-4">
          <div class="flex flex-wrap items-center gap-2">
              <h3 class="font-black text-lg text-slate-800 mr-1">Master Produk</h3>
              ${filterCabangHtml}
              ${filterStatusStokHtml}
          </div>
          
          <!-- SEARCH BAR PRODUK -->
          <div class="relative w-full md:w-64">
             <i class="fa-solid fa-search absolute left-3 top-3 text-slate-400"></i>
             <input type="text" id="prd-search" onkeyup="filterProdukUI()" class="w-full border border-slate-200 p-2 pl-9 rounded-lg text-sm font-bold outline-none focus:border-blue-500 bg-white shadow-sm" placeholder="Cari Nama / IMEI...">
          </div>

          <div class="flex items-center gap-2">
              <!-- TOMBOL HAPUS MASSAL -->
              <button id="btn-bulk-delete-prd" onclick="konfirmasiHapusMassal()" class="hidden bg-red-50 text-red-600 hover:bg-red-500 hover:text-white font-bold px-4 py-2.5 rounded-xl shadow-sm transition text-sm items-center admin-only"><i class="fa-solid fa-trash mr-2"></i> Hapus (<span id="count-bulk-prd">0</span>)</button>

              <button onclick="triggerImportProduk()" class="bg-indigo-50 text-indigo-600 hover:bg-indigo-500 hover:text-white font-bold p-2.5 rounded-xl shadow-sm transition admin-only" title="Import CSV (Bulk Upload)"><i class="fa-solid fa-file-import"></i></button>
              <button onclick="exportDataCSV('produk')" class="bg-emerald-50 text-emerald-600 hover:bg-emerald-500 hover:text-white font-bold p-2.5 rounded-xl shadow-sm transition" title="Export Excel"><i class="fa-solid fa-file-excel"></i></button>
              <button onclick="bukaFormProduk(false)" class="bg-blue-600 hover:bg-blue-700 text-white font-bold px-5 py-2.5 rounded-xl shadow-md transition text-sm flex items-center admin-only"><i class="fa-solid fa-plus mr-2"></i> Produk Baru</button>
          </div>
      </div> 
      <div id="form-wrap-produk" class="hidden bg-slate-50 p-5 rounded-2xl border border-blue-100 mb-6 relative shadow-sm">
          <h4 id="prd-title" class="font-black text-blue-700 mb-4 pb-2 border-b border-blue-200">Tambah Produk</h4>
          <div id="prd-inline-notif" class="hidden"></div>
          <input type="hidden" id="prd-action"><input type="hidden" id="prd-id">
          <div class="grid grid-cols-1 md:grid-cols-6 gap-4 mb-5">
              <div class="md:col-span-2"><label class="text-[10px] font-bold text-slate-500 uppercase">Barcode / IMEI</label><div class="flex gap-2"><textarea id="prd-bc" rows="1" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold outline-none focus:border-blue-500 bg-white resize-y" placeholder="Bisa scan multi IMEI (Enter)"></textarea><button onclick="bukaKamera('produk')" class="bg-blue-600 text-white px-3 rounded-lg hover:bg-blue-700 transition h-auto"><i class="fa-solid fa-camera"></i></button></div></div>
              <div class="md:col-span-2"><label class="text-[10px] font-bold text-slate-500 uppercase">Nama Produk</label><input type="text" id="prd-nm" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold outline-none focus:border-blue-500 bg-white"></div>
              <div class="md:col-span-2"><label class="text-[10px] font-bold text-slate-500 uppercase">Supplier Asal</label><select id="prd-sup" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold outline-none focus:border-blue-500 bg-white">${opsiSupplierHtml}</select></div>
              <div class="md:col-span-2"><label class="text-[10px] font-bold text-slate-500 uppercase">Kategori</label><select id="prd-kat" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold outline-none focus:border-blue-500 bg-white">${opsiKatHtml}</select></div>
              <div class="md:col-span-2"><label class="text-[10px] font-bold text-slate-500 uppercase">Warna (Opsional)</label><input type="text" id="prd-warna" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold outline-none focus:border-blue-500 bg-white" placeholder="Contoh: Hitam"></div>
              
              <div class="md:col-span-2"><label class="text-[10px] font-bold text-slate-500 uppercase">Satuan</label><select id="prd-sat" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold outline-none focus:border-blue-500 bg-white">${opsiSatuanHtml}</select></div>
              
              <div class="admin-only md:col-span-2"><label class="text-[10px] font-bold text-slate-500 uppercase">Harga Beli (Modal)</label><input type="text" inputmode="numeric" onkeyup="formatInputRibuan(this)" id="prd-beli" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold outline-none focus:border-blue-500 bg-white"></div>
              <div class="md:col-span-2"><label class="text-[10px] font-bold text-slate-500 uppercase">Harga Jual</label><input type="text" inputmode="numeric" onkeyup="formatInputRibuan(this)" id="prd-jual" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold outline-none focus:border-blue-500 bg-white"></div>
              <div class="admin-only md:col-span-1"><label class="text-[10px] font-bold text-slate-500 uppercase">Stok Awal</label><input type="number" id="prd-stok" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold outline-none focus:border-blue-500 bg-white"></div>
              <div class="md:col-span-1"><label class="text-[10px] font-bold text-slate-500 uppercase">Stok Min</label><input type="number" id="prd-minstok" value="0" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold outline-none focus:border-blue-500 bg-white"></div>
              <div class="md:col-span-6 bg-blue-50 p-3 rounded-xl border border-blue-200 shadow-inner admin-only">
                  <label class="text-[10px] font-black text-blue-700 uppercase tracking-widest"><i class="fa-solid fa-store mr-1"></i> Simpan Ke Cabang</label>
                  <select id="prd-cabang" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold outline-none focus:border-blue-500 bg-white mt-1 shadow-sm">${opsiCabangHtml}</select>
              </div>
          </div>
          <div class="flex gap-2">
              <button onclick="simpanFormProduk()" id="btn-submit-prd" class="bg-blue-600 text-white font-bold px-6 py-2.5 rounded-lg text-sm shadow hover:bg-blue-700 transition">Simpan Data</button>
              <button onclick="document.getElementById('form-wrap-produk').classList.add('hidden'); filterProdukUI();" class="bg-slate-200 text-slate-600 font-bold px-6 py-2.5 rounded-lg text-sm hover:bg-slate-300 transition">Batal</button>
          </div>
      </div> 
      <div class="flex-1 overflow-auto rounded-xl border border-slate-200 bg-white">
          <table class="w-full text-left min-w-[900px]">
              <thead class="bg-slate-100 text-[10px] text-slate-500 font-black uppercase tracking-wider sticky top-0 shadow-sm z-10">
                  <tr>
                      <th class="p-4 pl-4 w-10 text-center admin-only"><input type="checkbox" id="cb-check-all-prd" onchange="toggleCheckAllPrd(this.checked)" class="w-4 h-4 cursor-pointer"></th>
                      <th class="p-4">ID & Barcode</th>
                      <th class="p-4">Nama, Kategori & Lokasi</th>
                      <th class="p-4">${isAdminOrAbove() ? 'Modal / Jual' : 'Harga Jual'}</th>
                      <th class="p-4">Stok & Min</th>
                      <th class="p-4 pr-6 text-center admin-only">Aksi</th>
                  </tr>
              </thead>
              <tbody id="tabel-produk-ui" class="divide-y divide-slate-100 text-sm font-bold text-slate-700"></tbody>
          </table>
      </div> 
  </div>`; 
}

function filterProdukUI() { 
    let filterEl = document.getElementById('filter-cabang-produk');
    let statusEl = document.getElementById('filter-status-produk');
    let searchEl = document.getElementById('prd-search');
    
    let filterCabang = filterEl ? filterEl.value : 'SEMUA';
    let statusStok = statusEl ? statusEl.value : 'READY';
    let searchVal = searchEl ? searchEl.value.toLowerCase().trim() : '';
    
    let allowAllStock = canViewAllStock();
    let myCab = String(state.cabang).toUpperCase().trim();
    let fCab = String(filterCabang).toUpperCase().trim();
    let html = ""; 

    if(!state.data.produk || state.data.produk.length === 0) { 
        html = `<tr><td colspan="6" class="p-10 text-center text-slate-400 font-bold">Data Kosong.</td></tr>`; 
    } else { 
        let filteredProd = state.data.produk.filter(p => {
            let stokAktual = parseFloat(p.Stok_Saat_Ini) || 0;
            
            // FILTER BERDASARKAN STATUS STOK (READY / TERJUAL / SEMUA)
            if (statusStok === 'READY' && stokAktual <= 0) return false;
            if (statusStok === 'TERJUAL' && stokAktual > 0) return false;

            let rawCabang = p.Cabang || 'Pusat';
            let pCabang = String(rawCabang).toUpperCase().trim();
            if (!allowAllStock && pCabang !== myCab) return false;
            if (allowAllStock && fCab !== 'SEMUA' && pCabang !== fCab) return false;
            
            if(searchVal) {
                let nm = String(p.Nama_Produk||"").toLowerCase();
                let bc = String(p.Barcode||"").toLowerCase();
                let idp = String(p.ID_Produk||"").toLowerCase();
                let wr = String(p.Warna||"").toLowerCase();
                let kt = String(p.Kategori||"").toLowerCase();
                if(!nm.includes(searchVal) && !bc.includes(searchVal) && !idp.includes(searchVal) && !wr.includes(searchVal) && !kt.includes(searchVal)) return false;
            }
            return true;
        });

        if(filteredProd.length === 0) {
            html = `<tr><td colspan="6" class="p-10 text-center text-slate-400 font-bold">Produk tidak ditemukan pada filter ini.</td></tr>`;
        } else {
            filteredProd.forEach(p => { 
                let rawCabang = p.Cabang || 'Pusat';
                let isHabis = parseFloat(p.Stok_Saat_Ini) <= 0; 
                let isWarning = parseFloat(p.Stok_Saat_Ini) <= parseFloat(p.Stok_Minimum || 0) && !isHabis;
                let stClass = isHabis ? "text-red-500 bg-red-50 px-2 py-1 rounded border border-red-200" : (isWarning ? "text-orange-500 bg-orange-50 px-2 py-1 rounded border border-orange-200" : "text-emerald-600 font-black"); 
                let labelStok = isHabis ? `TERJUAL (0)` : `${p.Stok_Saat_Ini} <span class="text-[10px] font-bold text-slate-400 uppercase">${escapeHtml(p.Satuan)}</span>`;
                let warnaHtml = p.Warna ? `<span class="text-[10px] bg-slate-100 px-2 py-0.5 rounded text-slate-600 border border-slate-200"><i class="fa-solid fa-palette mr-1 text-slate-400"></i>${escapeHtml(p.Warna)}</span>` : '';
                let supHtml = p.Supplier && p.Supplier !== '-' ? `<span class="text-[10px] bg-yellow-50 text-yellow-700 px-2 py-0.5 rounded font-bold border border-yellow-200"><i class="fa-solid fa-truck-fast mr-1"></i>${escapeHtml(p.Supplier)}</span>` : '';
                
                html += `<tr class="hover:bg-slate-50 transition">
                    <td class="p-4 pl-4 text-center admin-only"><input type="checkbox" class="cb-prd-item w-4 h-4 cursor-pointer" value="${escapeHtml(p.ID_Produk)}" onchange="checkPrdItem()"></td>
                    <td class="p-4"><p class="text-xs font-bold text-blue-600 font-mono">${escapeHtml(p.ID_Produk)}</p><p class="text-[10px] font-mono text-slate-400">${escapeHtml(p.Barcode||'-')}</p></td>
                    <td class="p-4"><p class="font-bold text-slate-800">${escapeHtml(p.Nama_Produk)}</p><div class="mt-1 flex flex-wrap gap-1"><span class="text-[10px] bg-slate-100 px-2 py-0.5 rounded text-slate-600 border border-slate-200"><i class="fa-solid fa-tag mr-1 text-slate-400"></i>${escapeHtml(p.Kategori)}</span> ${warnaHtml} ${supHtml} <span class="text-[10px] bg-blue-50 text-blue-600 px-2 py-0.5 rounded font-bold border border-blue-100 uppercase"><i class="fa-solid fa-location-dot mr-1"></i>${escapeHtml(rawCabang)}</span></div></td>
                    <td class="p-4"><p class="text-xs text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-200 inline-block font-bold font-mono admin-only mb-1">Modal: ${formatRp(p.Harga_Beli)}</p><p class="text-sm text-slate-800 font-black font-mono">Jual: ${formatRp(p.Harga_Jual)}</p></td>
                    <td class="p-4"><span class="${stClass} text-xs font-black">${labelStok}</span><p class="text-[10px] text-slate-400 mt-1 font-bold">Min Stok: ${p.Stok_Minimum || 0}</p></td>
                    <td class="p-4 pr-6 flex gap-2 justify-center items-center h-full admin-only mt-2">
                        <button onclick="bukaFormProduk(true, '${escapeJsStr(p.ID_Produk)}')" class="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 hover:bg-blue-600 hover:text-white transition shadow-sm border border-blue-100" title="Edit Modal / Produk"><i class="fa-solid fa-pen text-[10px]"></i></button>
                        <button onclick="konfirmasiHapusProduk('${escapeJsStr(p.ID_Produk)}')" class="w-8 h-8 rounded-lg bg-red-50 text-red-500 hover:bg-red-500 hover:text-white transition shadow-sm border border-red-100" title="Hapus"><i class="fa-solid fa-trash text-[10px]"></i></button>
                    </td>
                </tr>`; 
            }); 
        }
    } 
    let el = document.getElementById('tabel-produk-ui'); 
    if(el) { 
        el.innerHTML = html; 
        applyRoleVisibility();
    }
    
    let cbAll = document.getElementById('cb-check-all-prd');
    if(cbAll) cbAll.checked = false;
    checkPrdItem();
}
function bukaFormProduk(isEdit, idProduk) { 
    try {
        let wrap = document.getElementById('form-wrap-produk'); 
        wrap.classList.remove('hidden'); 
        document.getElementById('prd-inline-notif').classList.add('hidden'); 

        setTimeout(() => {
            wrap.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 100);

        let savedCabang = JSON.parse(localStorage.getItem('sanstech_list-gudang') || '["Pusat"]'); 
        if(!savedCabang.includes("Pusat")) savedCabang.unshift("Pusat");
        let opsiCabangHtml = ""; savedCabang.forEach(cab => opsiCabangHtml += `<option value="${cab}">${cab}</option>`);
        if(document.getElementById('prd-cabang')) document.getElementById('prd-cabang').innerHTML = opsiCabangHtml;
        
        let listKat = JSON.parse(localStorage.getItem('sanstech_list-kat') || '["Umum"]');
        let opsiKatHtml = ""; listKat.forEach(k => opsiKatHtml += `<option value="${k}">${k}</option>`);
        if(document.getElementById('prd-kat')) document.getElementById('prd-kat').innerHTML = opsiKatHtml;
        
        let listSatuan = JSON.parse(localStorage.getItem('sanstech_list-satuan') || '["Pcs", "Unit"]');
        let opsiSatuanHtml = ""; listSatuan.forEach(s => opsiSatuanHtml += `<option value="${s}">${s}</option>`);
        if(document.getElementById('prd-sat')) document.getElementById('prd-sat').innerHTML = opsiSatuanHtml;

        let opsiSupplierHtml = `<option value="-">-- Tanpa Supplier --</option>`;
        if(state.data.supplier) { 
            state.data.supplier.forEach(s => { 
                opsiSupplierHtml += `<option value="${s.Nama_Supplier}">${s.Nama_Supplier}</option>`; 
            }); 
        }
        if(document.getElementById('prd-sup')) document.getElementById('prd-sup').innerHTML = opsiSupplierHtml;

        if(!isEdit) { 
            document.getElementById('prd-title').innerText = "Tambah Produk Baru"; document.getElementById('prd-action').value = "CREATE"; 
            ['prd-id','prd-bc','prd-nm','prd-warna','prd-beli','prd-jual','prd-stok'].forEach(id => { let el = document.getElementById(id); if(el) el.value = ""; }); 
            if(listSatuan.length > 0 && document.getElementById('prd-sat')) document.getElementById('prd-sat').value = listSatuan[0];
            document.getElementById('prd-minstok').value = "0"; 
            document.getElementById('prd-stok').readOnly = false; 
            if(document.getElementById('prd-cabang')) document.getElementById('prd-cabang').value = state.cabang || "Pusat"; 
            if(document.getElementById('prd-sup')) document.getElementById('prd-sup').value = "-";
            setTimeout(() => { document.getElementById('prd-bc').focus(); }, 300);
        } else { 
            document.getElementById('prd-title').innerText = "Edit Data Produk"; document.getElementById('prd-action').value = "UPDATE"; 
            let p = state.data.produk.find(x => String(x.ID_Produk) === String(idProduk));
            if(!p) { showInlineNotif('error', 'Data tidak ditemukan!'); return; }
            document.getElementById('prd-id').value = p.ID_Produk || ""; document.getElementById('prd-bc').value = p.Barcode || ""; 
            document.getElementById('prd-nm').value = p.Nama_Produk || ""; 
            if(!listKat.includes(p.Kategori)) document.getElementById('prd-kat').innerHTML += `<option value="${p.Kategori}">${p.Kategori}</option>`;
            document.getElementById('prd-kat').value = p.Kategori || ""; 
            if(p.Satuan && !listSatuan.includes(p.Satuan)) document.getElementById('prd-sat').innerHTML += `<option value="${p.Satuan}">${p.Satuan}</option>`;
            document.getElementById('prd-sat').value = p.Satuan || listSatuan[0];
            document.getElementById('prd-warna').value = p.Warna || "";
            document.getElementById('prd-beli').value = p.Harga_Beli ? parseInt(p.Harga_Beli).toLocaleString('id-ID') : ""; document.getElementById('prd-jual').value = p.Harga_Jual ? parseInt(p.Harga_Jual).toLocaleString('id-ID') : ""; 
            document.getElementById('prd-minstok').value = p.Stok_Minimum || "0"; 
            document.getElementById('prd-stok').value = p.Stok_Saat_Ini || ""; 
            document.getElementById('prd-stok').readOnly = true; 
            if(document.getElementById('prd-sup')) { document.getElementById('prd-sup').value = p.Supplier || "-"; }
            if(document.getElementById('prd-cabang')) {
                let cbVal = p.Cabang || "Pusat";
                if(!savedCabang.includes(cbVal)) document.getElementById('prd-cabang').innerHTML += `<option value="${cbVal}">${cbVal}</option>`;
                document.getElementById('prd-cabang').value = cbVal; 
            }
            setTimeout(() => { document.getElementById('prd-jual').focus(); }, 300);
        } 
    } catch(e) { console.error("Error Form: ", e); showInlineNotif('error', 'Error Sistem Buka Form: ' + e.message); }
}
async function simpanFormProduk() { 
    try {
        let act = document.getElementById('prd-action').value; 
        let cbg = document.getElementById('prd-cabang') ? document.getElementById('prd-cabang').value : state.cabang; 
        let barcodeRaw = document.getElementById('prd-bc').value.trim(); 
        let idPrd = document.getElementById('prd-id').value;
        let supVal = document.getElementById('prd-sup') ? document.getElementById('prd-sup').value : "-";

        let barcodes = barcodeRaw === "" ? [""] : barcodeRaw.split(/[\n,]+/).map(b => b.trim()).filter(b => b);

        if (act === 'UPDATE' && barcodes.length > 1) {
            let e = document.getElementById('prd-inline-notif'); 
            e.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> Mode EDIT hanya bisa mengubah 1 IMEI!`; 
            e.className = "text-xs font-bold p-3 rounded-lg mb-4 bg-red-50 text-red-500 border border-red-100 block"; e.classList.remove('hidden'); return;
        }

        // VALIDASI DOUBLE IMEI
        for (let bCari of barcodes) {
            if (bCari !== "" && bCari !== "-") {
                let bClean = bCari.toUpperCase().replace(/\s+/g, '');
                let cekDuplikat = state.data.produk.find(p => String(p.Barcode || "").toUpperCase().replace(/\s+/g, '') === bClean);
                
                if (cekDuplikat && (act === 'CREATE' || (act === 'UPDATE' && cekDuplikat.ID_Produk !== idPrd))) {
                    let statusStok = parseFloat(cekDuplikat.Stok_Saat_Ini) <= 0 ? "(Sudah Terjual/Habis)" : "(Gudang: " + (cekDuplikat.Cabang || 'Pusat') + ")";
                    let e = document.getElementById('prd-inline-notif'); 
                    e.innerHTML = `<i class="fa-solid fa-triangle-exclamation text-lg mb-1 block"></i> GAGAL! IMEI <b>${bCari}</b> sudah terdaftar pada produk:<br><b>${cekDuplikat.Nama_Produk}</b> ${statusStok}.`; 
                    e.className = "text-xs font-bold p-4 rounded-xl mb-4 bg-red-50 text-red-600 border border-red-200 block text-center"; e.classList.remove('hidden'); return; 
                }
            }
        }
        
        if(!document.getElementById('prd-nm').value || !document.getElementById('prd-jual').value) { let e=document.getElementById('prd-inline-notif'); e.innerText="Nama Produk dan Harga Jual Wajib Diisi!"; e.className="text-xs font-bold p-3 rounded-lg mb-4 bg-red-50 text-red-500 border border-red-100 block"; e.classList.remove('hidden'); return; } 
        let btn = document.getElementById('btn-submit-prd'); btn.innerText = "Memproses..."; btn.disabled = true; 
        
        let successCount = 0;
        let lastMsg = "";

        for (let bCari of barcodes) {
            let isImei = bCari !== "" && bCari !== "-";
            let qtyFisik = isImei ? 1 : (parseFloat(document.getElementById('prd-stok').value) || 0);

            let obj = { 
                Barcode: bCari, 
                Nama_Produk: document.getElementById('prd-nm').value, 
                Supplier: supVal,
                Kategori: document.getElementById('prd-kat').value, 
                Warna: document.getElementById('prd-warna').value, 
                Harga_Beli: parseAngka(document.getElementById('prd-beli').value), 
                Harga_Jual: parseAngka(document.getElementById('prd-jual').value), 
                Diskon: 0, 
                Stok_Saat_Ini: qtyFisik, 
                Stok_Minimum: document.getElementById('prd-minstok').value, 
                Satuan: document.getElementById('prd-sat').value, 
                Cabang: cbg 
            }; 
            
            let res = await requestAPIWithAuth('crudDataMaster', {modul: 'Produk', action: act, key: 'ID_Produk', id: idPrd, obj: obj});
            if(res.status) { 
                successCount++;
            } else { 
                lastMsg = res.msg;
            }
        }

        if(successCount > 0) { 
            document.getElementById('form-wrap-produk').classList.add('hidden'); 
            syncDataLiveBackground(); 
            showInlineNotif('success', `Berhasil menyimpan ${successCount} data produk!`);
        } else { 
            let e=document.getElementById('prd-inline-notif'); e.innerText = lastMsg || "Gagal menyimpan data!"; e.className="text-xs font-bold p-3 rounded-lg mb-4 bg-red-50 text-red-500 border border-red-100 block"; e.classList.remove('hidden'); 
        } 
        btn.innerText = "Simpan Data"; btn.disabled = false; 
    } catch(e) { console.error(e); }
}

let deleteIdTemp = "";
function konfirmasiHapusProduk(id) {
    deleteIdTemp = id;
    bukaModalConfirm("Hapus Produk", `Yakin ingin menghapus permanen produk ${id}? Data ini tidak bisa dikembalikan.`, "hapus", eksekusiHapusProduk);
}
async function eksekusiHapusProduk() {
    showInlineNotif('info', 'Menghapus produk dari sistem...');
    let res = await requestAPIWithAuth('crudDataMaster', {modul: 'Produk', action: 'DELETE', key: 'ID_Produk', id: deleteIdTemp, obj: {}});
    if(res.status) {
        showInlineNotif('success', 'Produk berhasil dihapus permanen!');
        syncDataLiveBackground();
    } else {
        showInlineNotif('error', res.msg);
    }
}

// LOGIKA BARU: HAPUS MASSAL PRODUK
function toggleCheckAllPrd(isChecked) {
    let cbs = document.querySelectorAll('.cb-prd-item');
    cbs.forEach(cb => { cb.checked = isChecked; });
    checkPrdItem();
}

function checkPrdItem() {
    let cbs = document.querySelectorAll('.cb-prd-item');
    let checkedCbs = document.querySelectorAll('.cb-prd-item:checked');
    let btnBulk = document.getElementById('btn-bulk-delete-prd');
    let cbAll = document.getElementById('cb-check-all-prd');
    let countSpan = document.getElementById('count-bulk-prd');
    
    if(!btnBulk || !cbAll) return;
    
    if(checkedCbs.length > 0) {
        btnBulk.classList.replace('hidden', 'flex');
        countSpan.innerText = checkedCbs.length;
    } else {
        btnBulk.classList.replace('flex', 'hidden');
        countSpan.innerText = "0";
    }
    
    if(cbs.length > 0 && cbs.length === checkedCbs.length) {
        cbAll.checked = true;
    } else {
        cbAll.checked = false;
    }
}

let tempBulkDeleteIds = [];
function konfirmasiHapusMassal() {
    let checkedCbs = document.querySelectorAll('.cb-prd-item:checked');
    if(checkedCbs.length === 0) return;
    
    tempBulkDeleteIds = Array.from(checkedCbs).map(cb => cb.value);
    bukaModalConfirm("Hapus Massal", `Yakin ingin menghapus ${tempBulkDeleteIds.length} produk sekaligus? Data tidak bisa dikembalikan!`, "hapus", eksekusiHapusMassal);
}

async function eksekusiHapusMassal() {
    if(tempBulkDeleteIds.length === 0) return;
    
    let btnBulk = document.getElementById('btn-bulk-delete-prd');
    let oriHtml = btnBulk.innerHTML;
    btnBulk.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-2"></i> Menghapus...`;
    btnBulk.disabled = true;
    
    let loader = document.getElementById('global-loader');
    if (loader) {
        loader.querySelector('p').innerText = "MENGHAPUS MASSAL...";
        loader.querySelectorAll('p')[1].innerText = `Menghapus ${tempBulkDeleteIds.length} data, mohon tunggu...`;
        loader.classList.replace('hidden', 'flex');
    }

    let successCount = 0;
    let failCount = 0;

    for(let i = 0; i < tempBulkDeleteIds.length; i++) {
        let id = tempBulkDeleteIds[i];
        let res = await requestAPIWithAuth('crudDataMaster', {modul: 'Produk', action: 'DELETE', key: 'ID_Produk', id: id, obj: {}});
        if(res.status) {
            state.data.produk = state.data.produk.filter(p => p.ID_Produk !== id);
            successCount++;
        } else {
            failCount++;
        }
        
        if (loader) {
            loader.querySelectorAll('p')[1].innerText = `Proses ${i+1} dari ${tempBulkDeleteIds.length}...`;
        }
    }
    
    if (loader) loader.classList.replace('flex', 'hidden');
    btnBulk.innerHTML = oriHtml;
    btnBulk.disabled = false;
    tempBulkDeleteIds = [];
    
    showInlineNotif('success', `Hapus massal selesai! Berhasil: ${successCount}`);
    
    syncDataLiveBackground(); 
    filterProdukUI(); 
}

function triggerImportProduk() {
    let inp = document.getElementById('csv-import-produk-input');
    if (!inp) {
        inp = document.createElement('input');
        inp.type = 'file';
        inp.id = 'csv-import-produk-input';
        inp.accept = '.csv,text/csv';
        inp.style.display = 'none';
        inp.onchange = prosesImportProdukCSV;
        document.body.appendChild(inp);
    }
    inp.value = '';
    inp.click();
}

async function prosesImportProdukCSV(event) {
    let file = event.target.files[0];
    if (!file) return;
    let text = await file.text();
    let lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l);
    if (lines.length < 2) return showInlineNotif('error', 'File CSV kosong atau tidak memiliki baris data!');

    let delimiter = lines[0].includes(';') ? ';' : ',';
    let parseRow = (row) => {
        let cols = [];
        let cur = '';
        let inQuotes = false;
        for (let i = 0; i < row.length; i++) {
            let ch = row[i];
            if (ch === '"') {
                if (inQuotes && row[i + 1] === '"') { cur += '"'; i++; }
                else { inQuotes = !inQuotes; }
            } else if (ch === delimiter && !inQuotes) {
                cols.push(cur.trim()); cur = '';
            } else { cur += ch; }
        }
        cols.push(cur.trim());
        return cols;
    };

    let headers = parseRow(lines[0].replace(/^\uFEFF/, '')).map(h => h.toLowerCase());
    let idxBc = headers.findIndex(h => h.includes('barcode') || h.includes('imei'));
    let idxNm = headers.findIndex(h => h.includes('nama'));
    let idxSup = headers.findIndex(h => h.includes('supplier'));
    let idxKat = headers.findIndex(h => h.includes('kategori'));
    let idxWrn = headers.findIndex(h => h.includes('warna'));
    let idxSat = headers.findIndex(h => h.includes('satuan'));
    let idxBeli = headers.findIndex(h => h.includes('beli') || h.includes('modal'));
    let idxJual = headers.findIndex(h => h.includes('jual'));
    let idxStok = headers.findIndex(h => h === 'stok' || h.includes('stok saat ini') || h.includes('qty'));
    let idxMin = headers.findIndex(h => h.includes('min'));
    let idxCab = headers.findIndex(h => h.includes('cabang'));

    if (idxNm === -1 || idxJual === -1) {
        return showInlineNotif('error', 'Format CSV harus memiliki kolom Nama Produk dan Harga Jual!');
    }

    let loader = document.getElementById('global-loader');
    if (loader) {
        loader.querySelector('p').innerText = "IMPORT CSV PRODUK...";
        loader.classList.replace('hidden', 'flex');
    }

    let successCount = 0;
    let skipCount = 0;
    for (let i = 1; i < lines.length; i++) {
        let cols = parseRow(lines[i]);
        let nm = cols[idxNm] || '';
        if (!nm) continue;
        let bc = idxBc > -1 ? (cols[idxBc] || '') : '';
        if (bc && bc !== '-') {
            let bClean = bc.toUpperCase().replace(/\s+/g, '');
            let isDup = state.data.produk.some(p => String(p.Barcode || '').toUpperCase().replace(/\s+/g, '') === bClean);
            if (isDup) { skipCount++; continue; }
        }
        let isImei = bc !== '' && bc !== '-';
        let stokVal = isImei ? 1 : (idxStok > -1 ? (parseFloat(cols[idxStok]) || 0) : 0);
        let obj = {
            Barcode: bc,
            Nama_Produk: nm,
            Supplier: idxSup > -1 ? (cols[idxSup] || '-') : '-',
            Kategori: idxKat > -1 ? (cols[idxKat] || 'Umum') : 'Umum',
            Warna: idxWrn > -1 ? (cols[idxWrn] || '') : '',
            Satuan: idxSat > -1 ? (cols[idxSat] || 'Pcs') : 'Pcs',
            Harga_Beli: idxBeli > -1 ? parseAngka(cols[idxBeli]) : 0,
            Harga_Jual: parseAngka(cols[idxJual]),
            Diskon: 0,
            Stok_Saat_Ini: stokVal,
            Stok_Minimum: idxMin > -1 ? (parseFloat(cols[idxMin]) || 0) : 0,
            Cabang: idxCab > -1 ? (cols[idxCab] || state.cabang) : state.cabang
        };
        if (loader) loader.querySelectorAll('p')[1].innerText = `Mengimpor baris ${i} dari ${lines.length - 1}...`;
        let res = await requestAPIWithAuth('crudDataMaster', { modul: 'Produk', action: 'CREATE', key: 'ID_Produk', id: '', obj: obj });
        if (res && res.status) successCount++;
    }

    if (loader) loader.classList.replace('flex', 'hidden');
    showInlineNotif('success', `Import selesai! Berhasil: ${successCount}${skipCount > 0 ? ', Dilewati (IMEI Duplikat): ' + skipCount : ''}`);
    syncDataLiveBackground();
}
// ====================================================================
// VIEW & FUNGSI: KELOLA STOK
// ====================================================================
function viewStok() { 
    let savedCabang = JSON.parse(localStorage.getItem('sanstech_list-gudang') || '["Pusat"]'); 
    if(!savedCabang.includes("Pusat")) savedCabang.unshift("Pusat");
    let opsiCabangTFHtml = `<option value="">-- Pilih Cabang Tujuan --</option>`; 
    savedCabang.forEach(cab => opsiCabangTFHtml += `<option value="${cab}">${cab}</option>`); 
    
    // Kategori untuk dropdown filter
    let listKat = JSON.parse(localStorage.getItem('sanstech_list-kat') || '["Umum"]');
    let opsiKat = `<option value="SEMUA">Semua Kategori</option>`; 
    listKat.forEach(k => opsiKat += `<option value="${k.toUpperCase()}">${k}</option>`);
    
    let filterCabangHtml = '';
    let roleNorm = String(state.role).toUpperCase().replace(/\s+/g, '');
    let allowAllStock = canViewAllStock();
    
    if(allowAllStock) {
        filterCabangHtml = `<select id="stok-filter-cabang" onchange="filterStokUI()" class="border-2 border-indigo-200 p-2 rounded-xl text-xs font-extrabold outline-none focus:border-blue-500 bg-white min-w-[180px] shadow-sm"><option value="SEMUA">Semua Cabang (All Gudang)</option>`;
        savedCabang.forEach(c => { filterCabangHtml += `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`; });
        filterCabangHtml += `</select>`;
    } else {
        filterCabangHtml = `<input type="text" id="stok-filter-cabang" value="${escapeHtml(state.cabang)}" class="border border-slate-200 p-2 rounded-xl text-xs font-bold bg-slate-100 cursor-not-allowed w-40 text-center uppercase" readonly>`;
    }
    let badgeAllGudang = allowAllStock ? `<span class="text-[10px] font-extrabold bg-gradient-to-r from-emerald-50 to-cyan-50 text-emerald-700 border border-emerald-200 px-2.5 py-1 rounded-full uppercase tracking-wide"><i class="fa-solid fa-earth-asia mr-1"></i>All Gudang Aktif</span>` : '';
    
    return `
    <div class="bg-white p-5 md:p-6 rounded-2xl shadow-sm border border-slate-100 flex flex-col h-full"> 
        <div class="flex flex-col md:flex-row justify-between md:items-center mb-5 gap-4 border-b border-slate-200 pb-4">
            <div class="flex flex-wrap items-center gap-2.5">
               <h3 class="font-extrabold text-lg text-slate-900">Kelola Stok & Mutasi</h3>
               ${badgeAllGudang}
               <button onclick="exportDataCSV('stok_pantau')" class="bg-emerald-50 text-emerald-600 hover:bg-emerald-500 hover:text-white text-[10px] font-bold px-3 py-1.5 rounded-lg shadow-sm transition" title="Export Sisa Stok"><i class="fa-solid fa-file-excel mr-1"></i> Sisa Stok</button>
               <button onclick="exportDataCSV('stok_mutasi')" class="bg-emerald-50 text-emerald-600 hover:bg-emerald-500 hover:text-white text-[10px] font-bold px-3 py-1.5 rounded-lg shadow-sm transition" title="Export Riwayat Mutasi"><i class="fa-solid fa-file-excel mr-1"></i> Mutasi</button>
            </div>
            <div class="flex items-center gap-2">
                <span class="text-xs font-bold text-slate-500 uppercase"><i class="fa-solid fa-filter mr-1"></i> Gudang:</span>
                ${filterCabangHtml}
            </div>
        </div> 
        <div class="flex gap-3 border-b border-slate-200 mb-4 font-bold text-sm overflow-x-auto">
            <div class="tab-custom active" onclick="switchStokTab('pantau', this)">Pemantauan Stok</div>
            <div class="tab-custom" onclick="switchStokTab('mutasi', this)">Riwayat Mutasi</div>
            <div class="tab-custom text-orange-500" onclick="switchStokTab('opname', this)"><i class="fa-solid fa-clipboard-check mr-1"></i> Stok Opname</div>
            <div class="tab-custom text-blue-500" onclick="switchStokTab('lacak', this)"><i class="fa-solid fa-magnifying-glass mr-1"></i> Lacak IMEI</div>
            <div class="tab-custom text-indigo-600" onclick="switchStokTab('transfer', this)"><i class="fa-solid fa-truck-fast mr-1"></i> Transfer & Surat Jalan</div>
        </div> 
        <div id="stok-pantau" class="flex-1 flex flex-col overflow-hidden">
            <div class="mb-3 flex flex-wrap gap-2 items-center">
                <div class="relative flex-1 min-w-[220px]">
                    <i class="fa-solid fa-search absolute left-3.5 top-3 text-slate-400 text-xs"></i>
                    <input type="text" id="pantau-search" onkeyup="filterStokUI()" placeholder="Cari cepat nama barang, tipe HP, warna, atau IMEI di semua gudang..." class="w-full border border-slate-200 p-2.5 pl-9 rounded-xl text-xs font-bold outline-none focus:border-blue-500 bg-slate-50 focus:bg-white">
                </div>
            </div>
            <div class="flex-1 overflow-auto rounded-2xl border border-slate-200 bg-white">
                <table class="w-full text-left min-w-[700px]"><thead class="bg-slate-100 text-[10px] text-slate-500 font-black uppercase tracking-wider sticky top-0 z-10"><tr><th class="p-4 pl-6">ID / Jumlah Unit</th><th class="p-4">Nama Produk, Warna & Lokasi Gudang</th><th class="p-4">Total Sisa Stok</th></tr></thead><tbody id="tabel-pantau-body" class="divide-y divide-slate-100 text-sm font-bold text-slate-700"></tbody></table>
            </div>
        </div> 
        <div id="stok-mutasi" class="hidden flex-1 overflow-auto rounded-2xl border border-slate-200 bg-white">
            <table class="w-full text-left min-w-[820px]"><thead class="bg-slate-100 text-[10px] text-slate-500 font-black uppercase tracking-wider sticky top-0 z-10"><tr><th class="p-4 pl-6">Waktu & Cabang</th><th class="p-4">Produk, IMEI & Warna</th><th class="p-4">Pergerakan</th><th class="p-4">Keterangan</th><th class="p-4 pr-6 text-center">Surat Jalan</th></tr></thead><tbody id="tabel-mutasi-body" class="divide-y divide-slate-100 text-sm font-bold text-slate-700"></tbody></table>
        </div> 
        <div id="stok-opname" class="hidden flex-1 flex flex-col">
            <div class="bg-orange-50 text-orange-800 p-4 rounded-xl mb-4 text-xs border border-orange-200 flex flex-col gap-3">
                <div class="flex flex-wrap justify-between items-center gap-3">
                    <p class="font-bold hidden md:block">Filter Kertas Kerja Opname:</p>
                    
                    <div class="flex gap-2 flex-1 md:flex-none">
                       <select id="opname-filter-kat" onchange="filterStokUI()" class="border border-orange-300 p-2 rounded-lg text-xs font-bold outline-none text-orange-800 bg-white shadow-sm">${opsiKat}</select>
                       <input type="text" id="opname-search" onkeyup="filterStokUI()" class="border border-orange-300 p-2 rounded-lg text-xs font-bold outline-none w-full md:w-48 bg-white shadow-sm" placeholder="Cari Nama Produk...">
                    </div>

                    <div class="flex gap-2 w-full md:w-auto mt-2 md:mt-0">
                        <button onclick="cetakFormOpname()" class="flex-1 md:flex-none bg-slate-800 text-white font-bold px-4 py-2 rounded-lg shadow hover:bg-slate-900 transition"><i class="fa-solid fa-print mr-1"></i> Cetak A4</button>
                        <button onclick="simpanOpnameMassal()" class="flex-1 md:flex-none bg-orange-600 text-white font-bold px-5 py-2 rounded-lg shadow hover:bg-orange-700 transition">Selesaikan Opname</button>
                    </div>
                </div>
                <p class="text-[10px] font-bold text-orange-600 bg-white p-2 rounded border border-orange-100"><i class="fa-solid fa-lightbulb text-orange-500 mr-1"></i> <b>SISTEM AUTO-GROUPING:</b> Barang dengan <b>Nama yang Sama</b> akan digabung jadi 1 baris untuk memudahkan hitung Total QTY fisik.</p>
            </div> 
            <div class="flex-1 overflow-auto rounded-xl border border-slate-200 bg-white relative">
                <table class="w-full text-left min-w-[800px]">
                    <thead class="bg-slate-100 text-[10px] text-slate-500 font-black uppercase tracking-wider sticky top-0 z-10 shadow-sm">
                        <tr><th class="p-4 pl-6">ID / Jml Item</th><th class="p-4">Nama Produk & Lokasi</th><th class="p-4 text-center">Total Stok Sistem</th><th class="p-4 text-center">Total Fisik Aktual</th><th class="p-4 text-center">Selisih</th><th class="p-4 pr-6">Catatan</th></tr>
                    </thead>
                    <tbody id="tabel-opname-body" class="divide-y divide-slate-100 text-sm font-bold text-slate-700"></tbody>
                    
                    <!-- TOTALAN QTY STOK OPNAME -->
                    <tfoot class="bg-slate-50 border-t-2 border-slate-200 sticky bottom-0 shadow-[0_-4px_6px_-1px_rgba(0,0,0,0.05)] z-10">
                        <tr>
                            <td colspan="2" class="p-4 pl-6 text-right font-black text-slate-600 uppercase tracking-widest text-xs">Total QTY Keseluruhan:</td>
                            <td class="p-4 text-center font-black text-blue-600 text-lg" id="op-total-sys">0</td>
                            <td class="p-4 text-center font-black text-orange-600 text-lg" id="op-total-fsk">0</td>
                            <td class="p-4 text-center font-black text-lg" id="op-total-selisih">0</td>
                            <td class="p-4 pr-6"></td>
                        </tr>
                    </tfoot>
                </table>
            </div> 
        </div> 
        <div id="stok-lacak" class="hidden flex-1"><div class="bg-slate-50 p-6 rounded-2xl shadow-sm border border-slate-200 max-w-lg mx-auto mt-6"><h3 class="font-bold text-center mb-4 text-lg">Pelacakan Posisi IMEI / Barcode</h3><div class="flex gap-2 mb-4"><input type="text" id="input-lacak-imei" onkeypress="if(event.key==='Enter') lacakImeiBarang()" placeholder="Scan/Ketik Barcode IMEI HP..." class="w-full border border-slate-300 p-3.5 rounded-xl font-bold bg-white focus:border-blue-500 outline-none"><button onclick="bukaKamera('lacak')" class="bg-blue-600 hover:bg-blue-700 text-white px-5 rounded-xl shadow-md transition" title="Scan Kamera"><i class="fa-solid fa-camera text-xl"></i></button></div><button onclick="lacakImeiBarang()" class="w-full bg-blue-600 text-white font-bold py-3.5 rounded-xl shadow-md hover:bg-blue-700 transition"><i class="fa-solid fa-search mr-2"></i>Lacak Posisi Sekarang</button></div><div id="hasil-lacak-imei" class="mt-6 hidden max-w-2xl mx-auto space-y-3"></div></div> 
        
        <div id="stok-transfer" class="hidden flex-1 overflow-y-auto">
            <div class="bg-slate-50 p-5 md:p-6 rounded-2xl shadow-sm border border-slate-200 max-w-5xl mx-auto mt-2">
                <div class="flex flex-col md:flex-row justify-between md:items-center gap-3 mb-5 border-b border-slate-200 pb-3">
                    <div>
                        <h3 class="font-black text-lg text-slate-800 flex items-center gap-2"><i class="fa-solid fa-truck-fast text-indigo-600"></i> Transfer Stok Multi-Barang & Multi-IMEI Antar Cabang</h3>
                        <p class="text-xs font-bold text-slate-400 mt-0.5">Bisa kirim banyak barang dengan tipe sama (beda IMEI) maupun berbeda tipe sekaligus dalam satu kali proses.</p>
                    </div>
                    <div class="flex flex-wrap items-center gap-2">
                        <button id="btn-cetak-sj-tf" onclick="cetakSuratJalanTransfer(null, 'a4')" class="${window.lastTransferReceipt || getRiwayatSuratJalanLokal().length > 0 ? 'flex' : 'hidden'} bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold px-4 py-2 rounded-xl text-xs items-center gap-1.5 shadow-md transition"><i class="fa-solid fa-print"></i> Print Surat Jalan (A4)</button>
                        <button id="btn-wa-sj-tf" onclick="kirimWASuratJalan()" class="${window.lastTransferReceipt || getRiwayatSuratJalanLokal().length > 0 ? 'flex' : 'hidden'} bg-teal-50 text-teal-700 hover:bg-teal-600 hover:text-white border border-teal-200 font-extrabold px-3.5 py-2 rounded-xl text-xs items-center gap-1.5 shadow-sm transition"><i class="fa-brands fa-whatsapp"></i> Kirim WA</button>
                    </div>
                </div>

                <!-- PILIH GUDANG ASAL, TUJUAN & CATATAN KURIR -->
                <div class="grid grid-cols-1 md:grid-cols-3 gap-3.5 mb-5">
                    <div class="bg-white p-3.5 rounded-xl border border-slate-200 shadow-sm">
                        <label class="text-[10px] font-black text-slate-400 uppercase tracking-wider block mb-1"><i class="fa-solid fa-warehouse text-slate-400 mr-1"></i> Dari Gudang (Cabang Asal)</label>
                        ${allowAllStock ? `
                        <select id="tf-asal" onchange="onChangeCabangAsalTf()" class="w-full border border-slate-200 p-2.5 rounded-lg bg-slate-50 font-black text-sm text-slate-700 outline-none focus:border-indigo-500">
                            <option value="SEMUA">Semua Cabang (Sesuai Lokasi Barang)</option>
                            ${savedCabang.map(cab => `<option value="${escapeHtml(cab)}" ${String(cab).toUpperCase().trim() === String(state.cabang).toUpperCase().trim() ? 'selected' : ''}>${escapeHtml(cab)}</option>`).join('')}
                        </select>
                        ` : `
                        <input type="text" id="tf-asal" value="${escapeHtml(state.cabang)}" class="w-full border border-slate-200 p-2.5 rounded-lg bg-slate-100 font-black text-sm text-slate-600 cursor-not-allowed" disabled>
                        `}
                    </div>
                    <div class="bg-indigo-50/60 p-3.5 rounded-xl border border-indigo-200 shadow-sm">
                        <label class="text-[10px] font-black text-indigo-700 uppercase tracking-wider block mb-1"><i class="fa-solid fa-location-dot text-indigo-500 mr-1"></i> Tujuan Cabang Penerima *</label>
                        <select id="tf-tujuan" class="w-full border border-indigo-300 p-2.5 rounded-lg bg-white font-black text-sm text-indigo-900 outline-none focus:border-indigo-600">${opsiCabangTFHtml}</select>
                    </div>
                    <div class="bg-white p-3.5 rounded-xl border border-slate-200 shadow-sm">
                        <label class="text-[10px] font-black text-slate-400 uppercase tracking-wider block mb-1"><i class="fa-solid fa-person-biking text-slate-400 mr-1"></i> Nama Kurir / Catatan SJ (Opsional)</label>
                        <input type="text" id="tf-catatan" placeholder="Cth: Kurir Andi / Kirim Sore" class="w-full border border-slate-200 p-2.5 rounded-lg bg-slate-50 focus:bg-white font-bold text-sm text-slate-700 outline-none focus:border-indigo-500">
                    </div>
                </div>

                <!-- AREA INPUT 1 & 2: SCAN MULTI-IMEI + DROPDOWN MULTI-SELECT -->
                <div class="grid grid-cols-1 lg:grid-cols-12 gap-3 mb-5">
                    <!-- SCAN / PASTE MULTI-IMEI CEPAT -->
                    <div class="lg:col-span-5 flex gap-2">
                        <div class="relative flex-1">
                            <i class="fa-solid fa-barcode absolute left-3.5 top-3.5 text-slate-400"></i>
                            <input type="text" id="tf-scan-input" onkeypress="if(event.key==='Enter') prosesInputScanTf()" class="w-full border border-slate-300 p-3 pl-10 rounded-xl bg-white font-bold text-xs outline-none focus:border-indigo-500 shadow-sm" placeholder="Scan / Ketik Multi-IMEI (Enter)..." autocomplete="off">
                        </div>
                        <button onclick="prosesInputScanTf()" class="bg-indigo-600 hover:bg-indigo-700 text-white px-3.5 rounded-xl font-bold text-xs shadow-sm transition shrink-0" title="Tambah dari Kode/IMEI"><i class="fa-solid fa-plus mr-1"></i>IMEI</button>
                        <button onclick="bukaKamera('tf')" class="bg-blue-600 hover:bg-blue-700 text-white w-11 rounded-xl shadow-sm transition flex items-center justify-center shrink-0" title="Scan Kamera"><i class="fa-solid fa-camera"></i></button>
                    </div>

                    <!-- CUSTOM MULTI-SELECT SEARCHABLE DROPDOWN PRODUK -->
                    <div class="lg:col-span-7 relative">
                        <div id="tf-prd-overlay" class="hidden fixed inset-0 z-30" onclick="toggleTfDropdown()"></div>
                        <input type="hidden" id="tf-produk" value="">
                        <div class="w-full border-2 border-indigo-200 hover:border-indigo-400 p-3 pl-10 rounded-xl bg-white font-bold text-xs md:text-sm flex justify-between items-center cursor-pointer transition relative z-40 shadow-sm" onclick="toggleTfDropdown()">
                            <i class="fa-solid fa-boxes-stacked absolute left-3.5 top-3.5 text-indigo-500"></i>
                            <span id="tf-prd-label" class="truncate text-slate-700">-- Cari & Pilih Barang / Multi-IMEI (Klik untuk Buka Daftar) --</span>
                            <span class="bg-indigo-50 text-indigo-600 text-[10px] font-black px-2 py-0.5 rounded border border-indigo-100 ml-2 shrink-0"><i class="fa-solid fa-chevron-down mr-1"></i>Pilih</span>
                        </div>
                        <div id="tf-prd-dropdown" class="hidden absolute top-full left-0 w-full mt-1.5 bg-white border-2 border-indigo-200 rounded-2xl shadow-2xl z-50 flex-col overflow-hidden max-h-96">
                            <div class="p-3 border-b border-slate-100 sticky top-0 bg-slate-50 space-y-2">
                                <div class="flex gap-2">
                                    <select id="tf-prd-kat" onchange="filterListTf()" class="border border-slate-300 bg-white p-2 rounded-lg text-xs font-bold outline-none focus:border-indigo-500 w-36 shrink-0">${opsiKat}</select>
                                    <div class="relative flex-1">
                                        <i class="fa-solid fa-search absolute left-3 top-2.5 text-slate-400 text-xs"></i>
                                        <input type="text" id="tf-prd-search" onkeyup="filterListTf()" class="w-full bg-white border border-slate-300 p-2 pl-8 rounded-lg text-xs font-bold outline-none focus:border-indigo-500" placeholder="Ketik Nama Produk / Tipe / IMEI / Warna..." autocomplete="off">
                                    </div>
                                </div>
                                <div class="flex justify-between items-center gap-2">
                                    <span class="text-[10px] font-bold text-slate-500"><i class="fa-solid fa-hand-pointer text-indigo-500 mr-1"></i>Klik per IMEI atau pilih per kelompok tipe sekaligus</span>
                                    <div class="flex gap-1.5 shrink-0">
                                        <button type="button" onclick="pilihSemuaHasilFilterTf()" class="bg-indigo-50 hover:bg-indigo-600 text-indigo-600 hover:text-white border border-indigo-200 text-[10px] font-black px-2.5 py-1 rounded-lg transition"><i class="fa-solid fa-check-double mr-1"></i>Pilih Semua Hasil Cari</button>
                                        <button type="button" onclick="toggleTfDropdown()" class="bg-slate-800 hover:bg-black text-white text-[10px] font-black px-3 py-1 rounded-lg transition">Selesai</button>
                                    </div>
                                </div>
                            </div>
                            <div id="tf-prd-list" class="overflow-y-auto flex-1 p-2 space-y-1.5 divide-y divide-slate-50"></div>
                        </div>
                    </div>
                </div>

                <!-- REKAP PER TIPE BARANG -->
                <div id="tf-rekap-wrap" class="hidden mb-4 bg-indigo-50/70 border border-indigo-100 p-3 rounded-xl">
                    <p class="text-[10px] font-black text-indigo-700 uppercase tracking-wider mb-1.5"><i class="fa-solid fa-layer-group mr-1"></i> Ringkasan Tipe Barang & IMEI yang Dipilih:</p>
                    <div id="tf-rekap-tipe" class="flex flex-wrap gap-1.5"></div>
                </div>

                <!-- TABEL KERANJANG / DAFTAR BARANG TRANSFER -->
                <div class="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm mb-5">
                    <div class="bg-slate-100 px-4 py-3 border-b border-slate-200 flex flex-wrap justify-between items-center gap-2">
                        <div class="flex items-center gap-2">
                            <h4 class="font-black text-xs text-slate-700 uppercase tracking-wider"><i class="fa-solid fa-clipboard-list text-indigo-600 mr-1.5"></i>Daftar Barang Akan Ditransfer</h4>
                            <span class="bg-indigo-100 text-indigo-700 text-[10px] font-black px-2 py-0.5 rounded-full"><span id="tf-count-baris">0</span> Baris/IMEI</span>
                            <span class="bg-emerald-100 text-emerald-700 text-[10px] font-black px-2 py-0.5 rounded-full"><span id="tf-count-unit">0</span> Total Unit</span>
                        </div>
                        <button onclick="kosongkanKeranjangTf()" id="btn-clear-tf" class="hidden text-[11px] font-bold text-red-500 hover:text-red-700 bg-red-50 hover:bg-red-100 px-3 py-1 rounded-lg border border-red-200 transition"><i class="fa-solid fa-trash-can mr-1"></i>Kosongkan Daftar</button>
                    </div>
                    <div class="overflow-x-auto max-h-96">
                        <table class="w-full text-left min-w-[680px]">
                            <thead class="bg-slate-50 text-[10px] text-slate-500 font-black uppercase tracking-wider border-b border-slate-200 sticky top-0 z-10">
                                <tr>
                                    <th class="p-3 pl-4 w-10 text-center">No</th>
                                    <th class="p-3">Nama Produk / Tipe</th>
                                    <th class="p-3">IMEI / Barcode & Warna</th>
                                    <th class="p-3 text-center">Gudang Asal</th>
                                    <th class="p-3 text-center">Stok</th>
                                    <th class="p-3 text-center w-36">Qty Kirim</th>
                                    <th class="p-3 pr-4 text-center w-14">Aksi</th>
                                </tr>
                            </thead>
                            <tbody id="tf-cart-body" class="divide-y divide-slate-100 text-xs font-bold text-slate-700"></tbody>
                        </table>
                    </div>
                </div>

                <!-- TOMBOL EKSEKUSI TRANSFER MASSAL -->
                <div class="flex flex-col sm:flex-row justify-between items-center gap-3 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white p-4 rounded-2xl shadow-lg mb-6">
                    <div class="text-center sm:text-left">
                        <p class="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Total Pengiriman</p>
                        <p class="text-sm md:text-base font-black text-emerald-400"><span id="tf-footer-summary">0 Tipe Produk | 0 Baris/IMEI | 0 Unit</span></p>
                        <label class="inline-flex items-center gap-2 mt-1.5 cursor-pointer text-[11px] font-bold text-sky-300">
                            <input type="checkbox" id="tf-auto-print" checked class="w-3.5 h-3.5 rounded accent-emerald-500">
                            <span>Otomatis Print Surat Jalan (IMEI & Warna) setelah transfer</span>
                        </label>
                    </div>
                    <button id="btn-tf" class="w-full sm:w-auto bg-gradient-to-r from-indigo-500 to-blue-600 hover:from-indigo-400 hover:to-blue-500 text-white font-black px-8 py-3.5 rounded-xl shadow-lg transition flex items-center justify-center gap-2 text-sm" onclick="konfirmasiProsesTransferGudang()">
                        <i class="fa-solid fa-paper-plane"></i> Proses Pindah Gudang & Surat Jalan
                    </button>
                </div>

                <!-- RIWAYAT SURAT JALAN TRANSFER (CETAK ULANG KAPAN SAJA) -->
                <div class="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
                    <div class="bg-slate-50 px-4 py-3 border-b border-slate-200 flex justify-between items-center">
                        <h4 class="font-extrabold text-xs text-slate-700 uppercase tracking-wider"><i class="fa-solid fa-file-invoice text-emerald-600 mr-1.5"></i>Riwayat Surat Jalan Transfer (Cetak Ulang IMEI & Warna)</h4>
                        <span class="text-[10px] font-bold text-slate-400">Tersimpan otomatis di perangkat</span>
                    </div>
                    <div id="tf-riwayat-sj-list" class="p-3 space-y-2.5 max-h-72 overflow-y-auto"></div>
                </div>
            </div>
        </div> 
    </div> `; 
}

// ====================================================================
// LOGIKA MULTI-ITEM & MULTI-IMEI TRANSFER CABANG
// ====================================================================
function getSelectedCabangAsalTf() {
    if (!canViewAllStock()) return String(state.cabang || 'Pusat').trim();
    let el = document.getElementById('tf-asal');
    return el ? String(el.value || state.cabang || 'Pusat').trim() : String(state.cabang || 'Pusat').trim();
}

function onChangeCabangAsalTf() {
    filterListTf();
    renderKeranjangTransfer();
}

function getFilteredProdukForTf(searchVal = "") {
    let allowAllStock = canViewAllStock();
    let myCab = String(state.cabang || 'Pusat').toUpperCase().trim();
    let filterAsal = getSelectedCabangAsalTf().toUpperCase().trim();
    let katEl = document.getElementById('tf-prd-kat');
    let filterKat = katEl ? String(katEl.value || 'SEMUA').toUpperCase().trim() : 'SEMUA';

    let prodList = state.data.produk ? [...state.data.produk].sort((a, b) => {
        let cmp = String(a.Nama_Produk || '').localeCompare(String(b.Nama_Produk || ''));
        if (cmp !== 0) return cmp;
        return String(a.Barcode || '').localeCompare(String(b.Barcode || ''));
    }) : [];

    return prodList.filter(p => {
        if (parseFloat(p.Stok_Saat_Ini) <= 0) return false;
        let pCabang = String(p.Cabang || 'Pusat').toUpperCase().trim();
        if (!allowAllStock) {
            if (pCabang !== myCab) return false;
        } else {
            if (filterAsal !== 'SEMUA' && pCabang !== filterAsal) return false;
        }

        if (filterKat !== 'SEMUA' && String(p.Kategori || '').toUpperCase().trim() !== filterKat) {
            return false;
        }

        if (searchVal) {
            let s = searchVal.toLowerCase().trim();
            return String(p.Nama_Produk || '').toLowerCase().includes(s) ||
                   String(p.Barcode || '').toLowerCase().includes(s) ||
                   String(p.Warna || '').toLowerCase().includes(s) ||
                   String(p.Kategori || '').toLowerCase().includes(s) ||
                   String(p.ID_Produk || '').toLowerCase().includes(s);
        }
        return true;
    });
}

function pilihSemuaPerTipeTf(namaPrdNorm, cabangNorm) {
    if (!state.keranjangTransfer) state.keranjangTransfer = [];
    let search = document.getElementById('tf-prd-search');
    let val = search ? search.value : "";
    let filtered = getFilteredProdukForTf(val).filter(p =>
        String(p.Nama_Produk || '').trim().toUpperCase() === namaPrdNorm &&
        String(p.Cabang || 'Pusat').trim().toUpperCase() === cabangNorm
    );
    if (filtered.length === 0) return;

    let allInCart = filtered.every(p => state.keranjangTransfer.some(k => String(k.id_produk) === String(p.ID_Produk)));
    if (allInCart) {
        let idsToRemove = new Set(filtered.map(p => String(p.ID_Produk)));
        state.keranjangTransfer = state.keranjangTransfer.filter(k => !idsToRemove.has(String(k.id_produk)));
        showInlineNotif('info', `Semua unit '${filtered[0].Nama_Produk}' dibatalkan dari daftar transfer.`);
    } else {
        let added = 0;
        filtered.forEach(prd => {
            if (!state.keranjangTransfer.some(k => String(k.id_produk) === String(prd.ID_Produk))) {
                let hasImei = prd.Barcode && String(prd.Barcode).trim() !== '' && String(prd.Barcode).trim() !== '-';
                state.keranjangTransfer.push({
                    id_produk: prd.ID_Produk,
                    nama: prd.Nama_Produk,
                    kategori: prd.Kategori || 'Umum',
                    barcode: hasImei ? String(prd.Barcode).trim() : '-',
                    warna: (prd.Warna && prd.Warna !== '-') ? prd.Warna : '-',
                    satuan: prd.Satuan || 'Unit',
                    cabang_asal: prd.Cabang || state.cabang || 'Pusat',
                    stok_tersedia: parseFloat(prd.Stok_Saat_Ini) || 1,
                    qty: 1
                });
                added++;
            }
        });
        showInlineNotif('success', `${added} unit/IMEI '${filtered[0].Nama_Produk}' ditambahkan ke daftar transfer!`);
    }
    filterListTf();
    renderKeranjangTransfer();
}

function renderListTf(searchVal = "") {
    let listEl = document.getElementById('tf-prd-list');
    if (!listEl) return;

    if (!state.keranjangTransfer) state.keranjangTransfer = [];
    let filtered = getFilteredProdukForTf(searchVal);

    if (filtered.length === 0) {
        listEl.innerHTML = `<div class="p-6 text-center text-xs font-bold text-slate-400"><i class="fa-solid fa-box-open text-2xl mb-2 block text-slate-300"></i>Tidak ada barang yang cocok atau stok kosong di gudang asal ini.</div>`;
        return;
    }

    // Hitung jumlah unit per Nama_Produk di hasil filter untuk memudahkan identifikasi barang bernama sama dengan banyak IMEI
    let groupCountMap = {};
    let groupSelectedMap = {};
    filtered.forEach(p => {
        let key = String(p.Nama_Produk || '').trim().toUpperCase() + '__' + String(p.Cabang || 'Pusat').trim().toUpperCase();
        groupCountMap[key] = (groupCountMap[key] || 0) + 1;
        if (state.keranjangTransfer.some(k => String(k.id_produk) === String(p.ID_Produk))) {
            groupSelectedMap[key] = (groupSelectedMap[key] || 0) + 1;
        }
    });

    let html = "";
    let lastGroupKey = "";
    filtered.forEach(p => {
        let stokTersedia = parseFloat(p.Stok_Saat_Ini) || 0;
        let hasImei = p.Barcode && String(p.Barcode).trim() !== '' && String(p.Barcode).trim() !== '-';
        let isSingleImeiUnit = hasImei && stokTersedia === 1;
        let inCartIdx = state.keranjangTransfer.findIndex(k => String(k.id_produk) === String(p.ID_Produk));
        let inCartItem = inCartIdx > -1 ? state.keranjangTransfer[inCartIdx] : null;

        let pNameNorm = String(p.Nama_Produk || '').trim().toUpperCase();
        let pCabNorm = String(p.Cabang || 'Pusat').trim().toUpperCase();
        let key = pNameNorm + '__' + pCabNorm;
        let sameTypeCount = groupCountMap[key] || 1;
        let selectedInGroup = groupSelectedMap[key] || 0;

        if (sameTypeCount > 1 && key !== lastGroupKey) {
            lastGroupKey = key;
            let allGroupSelected = selectedInGroup === sameTypeCount;
            let btnGroupClass = allGroupSelected
                ? "bg-emerald-600 text-white hover:bg-red-500"
                : "bg-indigo-600 text-white hover:bg-indigo-700";
            let btnGroupLabel = allGroupSelected
                ? `<i class="fa-solid fa-check-double mr-1"></i>Terpilih Semua (${selectedInGroup}/${sameTypeCount})`
                : `<i class="fa-solid fa-layer-group mr-1"></i>+ Pilih Semua Tipe Ini (${selectedInGroup}/${sameTypeCount} IMEI)`;
            html += `<div class="bg-indigo-50/90 border border-indigo-200 px-3 py-2 rounded-xl flex justify-between items-center mt-2">
                <div>
                    <p class="text-xs font-black text-indigo-900"><i class="fa-solid fa-boxes-stacked text-indigo-600 mr-1.5"></i>${escapeHtml(p.Nama_Produk)}</p>
                    <p class="text-[10px] font-bold text-indigo-600">${sameTypeCount} Unit dengan IMEI Berbeda Tersedia di ${escapeHtml(p.Cabang || 'Pusat')}</p>
                </div>
                <button type="button" onclick="pilihSemuaPerTipeTf('${escapeJsStr(pNameNorm)}', '${escapeJsStr(pCabNorm)}')" class="${btnGroupClass} text-[10px] font-black px-2.5 py-1.5 rounded-lg shadow-sm transition shrink-0">${btnGroupLabel}</button>
            </div>`;
        } else if (sameTypeCount === 1) {
            lastGroupKey = key;
        }

        let infoImei = hasImei
            ? `<span class="text-[10px] bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded font-mono font-black border border-indigo-200 mt-1 inline-block"><i class="fa-solid fa-barcode mr-1"></i>IMEI/SN: ${escapeHtml(p.Barcode)}</span>`
            : `<span class="text-[9px] bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded font-mono border border-slate-200 mt-1 inline-block">ID: ${escapeHtml(p.ID_Produk)} (Non-IMEI)</span>`;
        let infoWarna = (p.Warna && p.Warna !== '-')
            ? `<span class="text-[9px] bg-amber-50 text-amber-700 px-1.5 py-0.5 rounded font-bold border border-amber-200 mt-1 inline-block ml-1"><i class="fa-solid fa-palette mr-1"></i>${escapeHtml(p.Warna)}</span>`
            : '';
        let infoCabang = `<span class="text-[9px] bg-blue-50 text-blue-600 px-1.5 py-0.5 rounded font-bold border border-blue-100 mt-1 inline-block ml-1 uppercase"><i class="fa-solid fa-store mr-1"></i>${escapeHtml(p.Cabang || 'Pusat')}</span>`;
        let infoMultiImeiTag = sameTypeCount > 1
            ? `<span class="text-[9px] bg-purple-50 text-purple-600 px-1.5 py-0.5 rounded font-black border border-purple-200 ml-1">IMEI Unik</span>`
            : '';

        let rowBg = inCartItem ? "bg-emerald-50/70 border border-emerald-200" : "hover:bg-indigo-50/60 border border-transparent";
        let actionBadge = "";
        if (inCartItem) {
            if (isSingleImeiUnit || inCartItem.qty >= stokTersedia) {
                actionBadge = `<span class="text-[10px] font-black text-white bg-emerald-600 hover:bg-red-500 px-2.5 py-1 rounded-lg shadow-sm transition inline-flex items-center gap-1"><i class="fa-solid fa-check"></i> Terpilih (${inCartItem.qty})</span>`;
            } else {
                actionBadge = `<span class="text-[10px] font-black text-emerald-700 bg-emerald-100 border border-emerald-300 px-2.5 py-1 rounded-lg transition inline-flex items-center gap-1"><i class="fa-solid fa-plus"></i> Di Daftar: ${inCartItem.qty}/${stokTersedia}</span>`;
            }
        } else {
            actionBadge = `<span class="text-[10px] font-black text-indigo-600 bg-indigo-50 group-hover:bg-indigo-600 group-hover:text-white border border-indigo-200 px-2.5 py-1 rounded-lg transition inline-flex items-center gap-1"><i class="fa-solid fa-plus"></i> Pilih</span>`;
        }

        let safeId = escapeJsStr(p.ID_Produk);
        html += `<div onclick="pilihProdukTf('${safeId}')" class="p-2.5 rounded-xl cursor-pointer transition flex justify-between items-center group ${rowBg} ${sameTypeCount > 1 ? 'ml-3 border-l-4 border-l-indigo-200' : ''}">
            <div class="flex-1 pr-3">
                <p class="font-black text-xs text-slate-800 group-hover:text-indigo-700 leading-tight">${escapeHtml(p.Nama_Produk)} ${infoMultiImeiTag}</p>
                <div class="flex flex-wrap items-center gap-0.5">${infoImei}${infoWarna}${infoCabang}</div>
            </div>
            <div class="text-right shrink-0 flex flex-col items-end gap-1">
                <span class="text-[10px] font-bold text-slate-500">Stok: <b class="text-emerald-600">${stokTersedia} ${escapeHtml(p.Satuan || 'Unit')}</b></span>
                ${actionBadge}
            </div>
        </div>`;
    });

    listEl.innerHTML = html;
}

function toggleTfDropdown() {
    let drop = document.getElementById('tf-prd-dropdown');
    let overlay = document.getElementById('tf-prd-overlay');
    let search = document.getElementById('tf-prd-search');
    if (!drop || !overlay) return;
    if (drop.classList.contains('hidden')) {
        drop.classList.replace('hidden', 'flex');
        overlay.classList.remove('hidden');
        if (search) search.value = "";
        renderListTf();
        setTimeout(() => { if (search) search.focus(); }, 100);
    } else {
        drop.classList.replace('flex', 'hidden');
        overlay.classList.add('hidden');
    }
}

function filterListTf() {
    let search = document.getElementById('tf-prd-search');
    let val = search ? search.value : "";
    renderListTf(val);
}

function pilihProdukTf(idProduk) {
    if (!state.keranjangTransfer) state.keranjangTransfer = [];
    let prd = state.data.produk.find(p => String(p.ID_Produk) === String(idProduk));
    if (!prd) return showInlineNotif('error', 'Produk tidak ditemukan!');

    let stokTersedia = parseFloat(prd.Stok_Saat_Ini) || 0;
    if (stokTersedia <= 0) return showInlineNotif('error', 'Stok produk ini kosong!');

    let hasImei = prd.Barcode && String(prd.Barcode).trim() !== '' && String(prd.Barcode).trim() !== '-';
    let isSingleImeiUnit = hasImei && stokTersedia === 1;

    let idx = state.keranjangTransfer.findIndex(k => String(k.id_produk) === String(prd.ID_Produk));
    if (idx > -1) {
        if (isSingleImeiUnit || state.keranjangTransfer[idx].qty >= stokTersedia) {
            // Toggle batal pilih jika sudah maksimal / unit IMEI tunggal
            let removed = state.keranjangTransfer.splice(idx, 1)[0];
            showInlineNotif('info', `${removed.nama} (${removed.barcode !== '-' ? removed.barcode : removed.id_produk}) dihapus dari daftar transfer.`);
        } else {
            state.keranjangTransfer[idx].qty += 1;
            showInlineNotif('success', `Qty ${prd.Nama_Produk} ditambah menjadi ${state.keranjangTransfer[idx].qty}.`);
        }
    } else {
        state.keranjangTransfer.push({
            id_produk: prd.ID_Produk,
            nama: prd.Nama_Produk,
            kategori: prd.Kategori || 'Umum',
            barcode: hasImei ? String(prd.Barcode).trim() : '-',
            warna: (prd.Warna && prd.Warna !== '-') ? prd.Warna : '-',
            satuan: prd.Satuan || 'Unit',
            cabang_asal: prd.Cabang || state.cabang || 'Pusat',
            stok_tersedia: stokTersedia,
            qty: 1
        });
    }

    filterListTf();
    renderKeranjangTransfer();
}

function pilihSemuaHasilFilterTf() {
    if (!state.keranjangTransfer) state.keranjangTransfer = [];
    let search = document.getElementById('tf-prd-search');
    let val = search ? search.value : "";
    let filtered = getFilteredProdukForTf(val);
    if (filtered.length === 0) return showInlineNotif('error', 'Tidak ada produk pada hasil pencarian untuk dipilih!');

    let addedCount = 0;
    filtered.forEach(prd => {
        let stokTersedia = parseFloat(prd.Stok_Saat_Ini) || 0;
        if (stokTersedia <= 0) return;
        let hasImei = prd.Barcode && String(prd.Barcode).trim() !== '' && String(prd.Barcode).trim() !== '-';
        let exists = state.keranjangTransfer.some(k => String(k.id_produk) === String(prd.ID_Produk));
        if (!exists) {
            state.keranjangTransfer.push({
                id_produk: prd.ID_Produk,
                nama: prd.Nama_Produk,
                kategori: prd.Kategori || 'Umum',
                barcode: hasImei ? String(prd.Barcode).trim() : '-',
                warna: (prd.Warna && prd.Warna !== '-') ? prd.Warna : '-',
                satuan: prd.Satuan || 'Unit',
                cabang_asal: prd.Cabang || state.cabang || 'Pusat',
                stok_tersedia: stokTersedia,
                qty: 1
            });
            addedCount++;
        }
    });

    filterListTf();
    renderKeranjangTransfer();
    if (addedCount > 0) {
        showInlineNotif('success', `${addedCount} barang/IMEI berhasil ditambahkan ke daftar transfer!`);
    } else {
        showInlineNotif('info', 'Semua barang pada hasil filter sudah ada di daftar transfer.');
    }
}

function tambahProdukTransferByKode(rawCode, fromCamera = false) {
    let code = String(rawCode || '').trim();
    if (!code) return false;
    if (!state.keranjangTransfer) state.keranjangTransfer = [];

    let allowAllStock = canViewAllStock();
    let myCab = String(state.cabang || 'Pusat').toUpperCase().trim();
    let filterAsal = getSelectedCabangAsalTf().toUpperCase().trim();

    let matches = (state.data.produk || []).filter(p =>
        String(p.Barcode || '').trim().toLowerCase() === code.toLowerCase() ||
        String(p.ID_Produk || '').trim().toLowerCase() === code.toLowerCase()
    );

    if (matches.length === 0) {
        showInlineNotif('error', `Kode / IMEI '${code}' tidak ditemukan di sistem!`);
        return false;
    }

    // Prioritaskan produk di gudang asal yang masih punya stok > 0
    let allowedMatches = matches.filter(p => {
        let pCab = String(p.Cabang || 'Pusat').toUpperCase().trim();
        if (!allowAllStock) return pCab === myCab;
        if (filterAsal !== 'SEMUA') return pCab === filterAsal;
        return true;
    });

    if (allowedMatches.length === 0) {
        let otherCab = matches[0].Cabang || 'Pusat';
        showInlineNotif('error', `IMEI/Produk '${code}' berada di cabang lain (${otherCab})!`);
        return false;
    }

    let prd = allowedMatches.find(p => parseFloat(p.Stok_Saat_Ini) > 0) || allowedMatches[0];
    let stokTersedia = parseFloat(prd.Stok_Saat_Ini) || 0;
    if (stokTersedia <= 0) {
        showInlineNotif('error', `Stok '${prd.Nama_Produk}' (${code}) sudah kosong / habis!`);
        return false;
    }

    let hasImei = prd.Barcode && String(prd.Barcode).trim() !== '' && String(prd.Barcode).trim() !== '-';
    let idx = state.keranjangTransfer.findIndex(k => String(k.id_produk) === String(prd.ID_Produk));
    if (idx > -1) {
        if (state.keranjangTransfer[idx].qty >= stokTersedia) {
            showInlineNotif('error', `IMEI/Produk '${prd.Nama_Produk}' (${code}) sudah ada di daftar transfer (maksimal stok: ${stokTersedia})!`);
            return false;
        }
        state.keranjangTransfer[idx].qty += 1;
    } else {
        state.keranjangTransfer.push({
            id_produk: prd.ID_Produk,
            nama: prd.Nama_Produk,
            kategori: prd.Kategori || 'Umum',
            barcode: hasImei ? String(prd.Barcode).trim() : '-',
            warna: (prd.Warna && prd.Warna !== '-') ? prd.Warna : '-',
            satuan: prd.Satuan || 'Unit',
            cabang_asal: prd.Cabang || state.cabang || 'Pusat',
            stok_tersedia: stokTersedia,
            qty: 1
        });
    }

    renderKeranjangTransfer();
    filterListTf();
    if (fromCamera) {
        showInlineNotif('success', `Berhasil menambahkan ${prd.Nama_Produk} (${hasImei ? prd.Barcode : prd.ID_Produk}) ke daftar transfer!`);
    }
    return true;
}

function prosesInputScanTf() {
    let inp = document.getElementById('tf-scan-input');
    if (!inp) return;
    let raw = inp.value.trim();
    if (!raw) return showInlineNotif('error', 'Scan atau ketik Barcode / IMEI terlebih dahulu!');

    // Bisa input multi-IMEI sekaligus dipisahkan spasi, koma, titik koma, atau baris baru
    let codes = raw.split(/[\n,;\s]+/).map(c => c.trim()).filter(c => c);
    let okCount = 0;
    codes.forEach(c => {
        if (tambahProdukTransferByKode(c, false)) okCount++;
    });

    if (okCount > 0) {
        inp.value = "";
        if (codes.length > 1) {
            showInlineNotif('success', `Berhasil menambahkan ${okCount} dari ${codes.length} IMEI/Barang ke daftar transfer!`);
        } else {
            showInlineNotif('success', `Barang/IMEI berhasil ditambahkan ke daftar transfer!`);
        }
    }
    inp.focus();
}

function ubahQtyTf(idx, delta) {
    if (!state.keranjangTransfer || !state.keranjangTransfer[idx]) return;
    let item = state.keranjangTransfer[idx];
    let nextQty = item.qty + delta;
    if (nextQty <= 0) {
        state.keranjangTransfer.splice(idx, 1);
    } else if (nextQty > item.stok_tersedia) {
        showInlineNotif('error', `Maksimal stok tersedia untuk ${item.nama} adalah ${item.stok_tersedia}!`);
        item.qty = item.stok_tersedia;
    } else {
        item.qty = nextQty;
    }
    renderKeranjangTransfer();
    filterListTf();
}

function ubahQtyTfDirect(idx, val) {
    if (!state.keranjangTransfer || !state.keranjangTransfer[idx]) return;
    let item = state.keranjangTransfer[idx];
    let num = parseFloat(val);
    if (isNaN(num) || num <= 0) {
        item.qty = 1;
    } else if (num > item.stok_tersedia) {
        showInlineNotif('error', `Stok gudang hanya tersedia ${item.stok_tersedia} ${item.satuan}!`);
        item.qty = item.stok_tersedia;
    } else {
        item.qty = num;
    }
    renderKeranjangTransfer();
    filterListTf();
}

function hapusItemTf(idx) {
    if (!state.keranjangTransfer) return;
    state.keranjangTransfer.splice(idx, 1);
    renderKeranjangTransfer();
    filterListTf();
}

function kosongkanKeranjangTf() {
    state.keranjangTransfer = [];
    renderKeranjangTransfer();
    filterListTf();
}

function renderKeranjangTransfer() {
    if (!state.keranjangTransfer) state.keranjangTransfer = [];
    let tbody = document.getElementById('tf-cart-body');
    if (!tbody) return;

    let countBaris = state.keranjangTransfer.length;
    let totalUnit = 0;
    let tipeMap = {};

    state.keranjangTransfer.forEach(item => {
        totalUnit += parseFloat(item.qty) || 0;
        let tKey = String(item.nama || 'Tanpa Nama').trim();
        if (!tipeMap[tKey]) tipeMap[tKey] = { qty: 0, imeiCount: 0, satuan: item.satuan || 'Unit' };
        tipeMap[tKey].qty += parseFloat(item.qty) || 0;
        if (item.barcode && item.barcode !== '-') tipeMap[tKey].imeiCount += 1;
    });

    let totalTipe = Object.keys(tipeMap).length;

    let elBaris = document.getElementById('tf-count-baris');
    let elUnit = document.getElementById('tf-count-unit');
    let elSummary = document.getElementById('tf-footer-summary');
    let btnClear = document.getElementById('btn-clear-tf');
    let rekapWrap = document.getElementById('tf-rekap-wrap');
    let rekapTipeEl = document.getElementById('tf-rekap-tipe');
    let prdLabel = document.getElementById('tf-prd-label');

    if (elBaris) elBaris.innerText = countBaris;
    if (elUnit) elUnit.innerText = totalUnit;
    if (elSummary) elSummary.innerText = `${totalTipe} Tipe Produk | ${countBaris} Baris/IMEI | ${totalUnit} Unit`;
    if (btnClear) {
        if (countBaris > 0) btnClear.classList.remove('hidden');
        else btnClear.classList.add('hidden');
    }
    if (prdLabel) {
        if (countBaris > 0) {
            prdLabel.innerText = `${countBaris} Barang/IMEI Dipilih (${totalTipe} Tipe, Total ${totalUnit} Unit) - Klik untuk Tambah Lagi`;
            prdLabel.classList.replace('text-slate-700', 'text-indigo-700');
        } else {
            prdLabel.innerText = "-- Cari & Pilih Barang / Multi-IMEI (Klik untuk Buka Daftar) --";
            prdLabel.classList.replace('text-indigo-700', 'text-slate-700');
        }
    }

    if (countBaris === 0) {
        if (rekapWrap) rekapWrap.classList.add('hidden');
        tbody.innerHTML = `<tr><td colspan="7" class="p-8 text-center text-slate-400 font-bold"><i class="fa-solid fa-boxes-packing text-3xl mb-2 block text-slate-300"></i>Daftar transfer masih kosong.<br><span class="text-[11px] font-normal">Pilih beberapa IMEI / barang dari daftar pencarian atau scan barcode di atas.</span></td></tr>`;
        return;
    }

    if (rekapWrap && rekapTipeEl) {
        rekapWrap.classList.remove('hidden');
        let chipsHtml = "";
        Object.keys(tipeMap).forEach(tName => {
            let d = tipeMap[tName];
            let imeiInfo = d.imeiCount > 0 ? ` (${d.imeiCount} IMEI)` : '';
            chipsHtml += `<span class="bg-white border border-indigo-200 text-indigo-800 text-[11px] font-black px-2.5 py-1 rounded-lg shadow-sm inline-flex items-center gap-1.5"><i class="fa-solid fa-box text-indigo-500"></i>${tName}: <b class="text-emerald-600">${d.qty} ${d.satuan}${imeiInfo}</b></span>`;
        });
        rekapTipeEl.innerHTML = chipsHtml;
    }

    let html = "";
    state.keranjangTransfer.forEach((item, idx) => {
        let hasImei = item.barcode && item.barcode !== '-';
        let badgeImei = hasImei
            ? `<span class="text-[11px] bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded font-mono font-black border border-indigo-200 inline-block"><i class="fa-solid fa-barcode mr-1"></i>${item.barcode}</span>`
            : `<span class="text-[10px] bg-slate-100 text-slate-500 px-2 py-0.5 rounded font-mono border border-slate-200 inline-block">Non-IMEI (${item.id_produk})</span>`;
        let badgeWarna = (item.warna && item.warna !== '-')
            ? `<span class="text-[10px] bg-amber-50 text-amber-700 px-2 py-0.5 rounded font-bold border border-amber-200 inline-block ml-1"><i class="fa-solid fa-palette mr-1"></i>${item.warna}</span>`
            : '';

        let sameNameCount = tipeMap[String(item.nama || 'Tanpa Nama').trim()] ? tipeMap[String(item.nama || 'Tanpa Nama').trim()].imeiCount : 0;
        let multiImeiBadge = (hasImei && sameNameCount > 1)
            ? `<span class="text-[9px] bg-purple-100 text-purple-700 px-1.5 py-0.5 rounded font-black border border-purple-200 ml-1">Multi-IMEI</span>`
            : '';

        html += `<tr class="hover:bg-slate-50 transition">
            <td class="p-3 pl-4 text-center text-slate-400 font-black">${idx + 1}</td>
            <td class="p-3">
                <p class="font-black text-slate-800 text-xs">${item.nama} ${multiImeiBadge}</p>
                <span class="text-[9px] bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded border border-slate-200 mt-0.5 inline-block"><i class="fa-solid fa-tag mr-1"></i>${item.kategori}</span>
            </td>
            <td class="p-3">${badgeImei}${badgeWarna}</td>
            <td class="p-3 text-center"><span class="text-[10px] bg-blue-50 text-blue-600 px-2 py-0.5 rounded border border-blue-100 font-black uppercase"><i class="fa-solid fa-store mr-1"></i>${item.cabang_asal}</span></td>
            <td class="p-3 text-center text-slate-500 font-black">${item.stok_tersedia} <span class="text-[9px] uppercase">${item.satuan}</span></td>
            <td class="p-3 text-center">
                <div class="inline-flex items-center bg-slate-100 rounded-lg border border-slate-300 overflow-hidden">
                    <button type="button" onclick="ubahQtyTf(${idx}, -1)" class="px-2.5 py-1 text-slate-600 hover:bg-slate-200 transition"><i class="fa-solid fa-minus text-[10px]"></i></button>
                    <input type="number" min="1" max="${item.stok_tersedia}" value="${item.qty}" onchange="ubahQtyTfDirect(${idx}, this.value)" class="w-12 text-center bg-white font-black text-xs text-indigo-700 py-1 outline-none border-x border-slate-200">
                    <button type="button" onclick="ubahQtyTf(${idx}, 1)" class="px-2.5 py-1 text-slate-600 hover:bg-slate-200 transition"><i class="fa-solid fa-plus text-[10px]"></i></button>
                </div>
            </td>
            <td class="p-3 pr-4 text-center">
                <button type="button" onclick="hapusItemTf(${idx})" class="w-7 h-7 rounded-lg bg-red-50 text-red-500 hover:bg-red-500 hover:text-white border border-red-100 transition inline-flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
            </td>
        </tr>`;
    });

    tbody.innerHTML = html;
}

function filterStokUI() { 
    let filterEl = document.getElementById('stok-filter-cabang');
    let filterCabang = filterEl ? filterEl.value : 'SEMUA';
    let allowAllStock = canViewAllStock();
    let myCab = String(state.cabang).toUpperCase().trim();
    let fCab = String(filterCabang).toUpperCase().trim();
    let pantauSearchEl = document.getElementById('pantau-search');
    let pantauSearch = pantauSearchEl ? pantauSearchEl.value.toLowerCase().trim() : '';
    let hS = "", hM = "", hO = ""; 

    if(state.data.produk && state.data.produk.length > 0) { 
        // 1. Filter Cabang Global & Sembunyikan Stok 0
        let filteredProd = state.data.produk.filter(p => {
            if(parseFloat(p.Stok_Saat_Ini) <= 0) return false;

            let pCabang = String(p.Cabang || 'Pusat').toUpperCase().trim();
            if (!allowAllStock) return pCabang === myCab;
            if (fCab !== 'SEMUA') return pCabang === fCab;
            return true;
        });

        // 2. PROSES GROUPING
        let groupedObj = {};
        filteredProd.forEach(p => {
            let pCabang = String(p.Cabang || 'Pusat').trim().toUpperCase();
            let nameKey = String(p.Nama_Produk).trim().toUpperCase() + "_" + pCabang; 
            
            if(!groupedObj[nameKey]) {
                groupedObj[nameKey] = {
                    Nama_Produk: p.Nama_Produk,
                    Kategori: p.Kategori,
                    Cabang: p.Cabang || 'Pusat',
                    Satuan: p.Satuan,
                    Stok_Saat_Ini: 0,
                    Stok_Minimum: 0,
                    Products: [] 
                };
            }
            groupedObj[nameKey].Stok_Saat_Ini += parseFloat(p.Stok_Saat_Ini) || 0;
            groupedObj[nameKey].Stok_Minimum = Math.max(groupedObj[nameKey].Stok_Minimum, parseFloat(p.Stok_Minimum) || 0);
            groupedObj[nameKey].Products.push(p);
        });

        let groupedArr = Object.values(groupedObj);

        // 3. Urutkan Abjad A-Z & Kategori
        groupedArr.sort((a, b) => {
            let katA = String(a.Kategori || "LAINNYA").toUpperCase();
            let katB = String(b.Kategori || "LAINNYA").toUpperCase();
            if(katA < katB) return -1;
            if(katA > katB) return 1;
            let cmpName = String(a.Nama_Produk || "").localeCompare(String(b.Nama_Produk || ""));
            if (cmpName !== 0) return cmpName;
            return String(a.Cabang || "").localeCompare(String(b.Cabang || ""));
        });

        // Render untuk Tabel Pantau Stok Biasa (mendukung pencarian nama / IMEI / warna / gudang)
        let currentKatS = "";
        groupedArr.forEach((g) => { 
            if (pantauSearch) {
                let matchGroup = String(g.Nama_Produk || '').toLowerCase().includes(pantauSearch) ||
                                 String(g.Cabang || '').toLowerCase().includes(pantauSearch) ||
                                 String(g.Kategori || '').toLowerCase().includes(pantauSearch) ||
                                 g.Products.some(p =>
                                    String(p.Barcode || '').toLowerCase().includes(pantauSearch) ||
                                    String(p.Warna || '').toLowerCase().includes(pantauSearch) ||
                                    String(p.ID_Produk || '').toLowerCase().includes(pantauSearch)
                                 );
                if (!matchGroup) return;
            }
            let isHabis = parseFloat(g.Stok_Saat_Ini) <= 0; 
            let isWarning = parseFloat(g.Stok_Saat_Ini) <= parseFloat(g.Stok_Minimum || 0) && !isHabis;
            let stClass = isHabis ? "text-red-500 bg-red-50 px-2 py-1 rounded border border-red-200" : (isWarning ? "text-orange-500 bg-orange-50 px-2 py-1 rounded border border-orange-200" : "text-emerald-600 font-black"); 
            let warnIcon = isWarning ? `<i class="fa-solid fa-triangle-exclamation text-orange-500 ml-2" title="Stok Menipis!"></i>` : '';
            
            let kat = String(g.Kategori || "LAINNYA").toUpperCase();

            if (kat !== currentKatS) {
                hS += `<tr class="bg-slate-200/70 border-y border-slate-300"><td colspan="3" class="p-3 pl-6 text-xs font-black text-slate-700 uppercase tracking-widest"><i class="fa-solid fa-tags mr-2 text-blue-500"></i> KATEGORI: ${escapeHtml(kat)}</td></tr>`;
                currentKatS = kat;
            }
            
            let idLabel = g.Products.length > 1 ? `<span class="bg-blue-100 text-blue-700 px-2 py-0.5 rounded text-[10px] font-black">${g.Products.length} UNIT/IMEI</span>` : `<span class="text-xs font-mono">${escapeHtml(g.Products[0].ID_Produk)}</span>`;
            let warnaUnik = [...new Set(g.Products.map(p => p.Warna).filter(w => w && w !== '-'))];
            let badgeWarna = warnaUnik.length > 0 ? warnaUnik.map(w => `<span class="text-[9px] bg-amber-50 text-amber-700 px-1.5 py-0.5 rounded border border-amber-200 ml-1"><i class="fa-solid fa-palette mr-1"></i>${escapeHtml(w)}</span>`).join('') : '';

            hS += `<tr class="hover:bg-slate-50 transition"><td class="p-4 pl-6 text-slate-500">${idLabel}</td><td class="p-4 text-slate-800 font-bold">${escapeHtml(g.Nama_Produk)}<div class="mt-1 flex flex-wrap items-center gap-1"><span class="text-[10px] bg-blue-50 text-blue-600 px-2 py-0.5 rounded border border-blue-100 uppercase inline-block font-extrabold"><i class="fa-solid fa-store mr-1"></i>${escapeHtml(g.Cabang)}</span>${badgeWarna}</div></td><td class="p-4"><span class="${stClass} text-lg font-mono">${g.Stok_Saat_Ini}</span> <span class="text-[10px] font-bold text-slate-400 uppercase">${escapeHtml(g.Satuan||'')}</span>${warnIcon}</td></tr>`; 
        }); 

        // 4. Render untuk STOK OPNAME
        let opK = document.getElementById('opname-filter-kat') ? document.getElementById('opname-filter-kat').value : 'SEMUA';
        let opS = document.getElementById('opname-search') ? document.getElementById('opname-search').value.toLowerCase().trim() : '';

        let opnameGroups = [];
        groupedArr.forEach(g => {
            let kat = String(g.Kategori || "LAINNYA").toUpperCase();
            let passOpKat = (opK === 'SEMUA' || kat === opK);
            let passOpSearch = (opS === '' || String(g.Nama_Produk).toLowerCase().includes(opS));
            
            if(passOpKat && passOpSearch) {
                // HANYA MASUKKAN IMEI YANG BELUM TERJUAL (Meskipun filter global sudah, ini double safety)
                let activeProducts = g.Products.filter(p => parseFloat(p.Stok_Saat_Ini) > 0);
                if(activeProducts.length > 0) {
                    let opGroup = {
                        ...g, 
                        Products: activeProducts, 
                        Stok_Saat_Ini: activeProducts.reduce((sum, p) => sum + parseFloat(p.Stok_Saat_Ini || 0), 0)
                    };
                    opnameGroups.push(opGroup);
                }
            }
        });

        state.tempOpnameGroup = opnameGroups; 
        
        let currentKatO = "";
        if(opnameGroups.length === 0) {
             hO = `<tr><td colspan="6" class="p-8 text-center text-slate-400 font-bold">Data Opname kosong atau tidak ditemukan.</td></tr>`;
        } else {
            opnameGroups.forEach((g, idx) => {
                let kat = String(g.Kategori || "LAINNYA").toUpperCase();
                let brand = String(g.Nama_Produk || "TANPA NAMA").trim().split(' ')[0].toUpperCase();
                let groupOpname = `${kat} - Merek: ${brand}`;

                if (groupOpname !== currentKatO) {
                    hO += `<tr class="bg-orange-100 border-y border-orange-200"><td colspan="6" class="p-3 pl-6 text-xs font-black text-orange-800 uppercase tracking-widest"><i class="fa-solid fa-box-open mr-2"></i> ${kat} <span class="mx-2">|</span> MEREK: ${brand}</td></tr>`;
                    currentKatO = groupOpname;
                }
                
                let idLabel = g.Products.length > 1 ? `<span class="bg-blue-100 text-blue-700 px-2 py-0.5 rounded text-[10px] font-black">${g.Products.length} UNIT/IMEI</span>` : `<span class="text-xs">${g.Products[0].ID_Produk}</span>`;

                let detailImeiWarna = "";
                if(g.Products.length > 0) {
                    detailImeiWarna = `<div class="mt-2 flex flex-wrap gap-1">`;
                    g.Products.forEach(p => {
                        let imei = p.Barcode && p.Barcode !== '-' ? p.Barcode : p.ID_Produk;
                        let warna = p.Warna && p.Warna !== '-' ? ` | ${p.Warna}` : '';
                        detailImeiWarna += `<span class="text-[9px] bg-white border border-slate-200 text-slate-600 px-1.5 py-0.5 rounded font-mono shadow-sm whitespace-nowrap"><i class="fa-solid fa-mobile-screen-button text-slate-400 mr-1"></i>${imei}${warna}</span>`;
                    });
                    detailImeiWarna += `</div>`;
                }

                hO += `<tr class="hover:bg-slate-50 transition">
                    <td class="p-4 pl-6 text-slate-500 align-top pt-5">${idLabel}</td>
                    <td class="p-4 text-slate-800 font-bold whitespace-normal align-top">
                        <p class="mb-1">${g.Nama_Produk}</p>
                        <span class="text-[10px] bg-blue-50 text-blue-600 px-2 py-0.5 rounded border border-blue-100 uppercase inline-block"><i class="fa-solid fa-store mr-1"></i>${g.Cabang}</span>
                        ${detailImeiWarna}
                    </td>
                    <td class="p-4 text-center font-black text-blue-600 text-xl align-top pt-5" id="op-sys-${idx}">${g.Stok_Saat_Ini}</td>
                    <td class="p-4 text-center align-top pt-3"><input type="number" id="op-fisik-${idx}" value="${g.Stok_Saat_Ini}" onkeyup="hitungSelisih('${idx}')" onchange="hitungSelisih('${idx}')" class="w-24 border border-slate-300 p-2.5 rounded-xl font-black text-center outline-none focus:border-orange-500 bg-orange-50 text-orange-700 shadow-inner"></td>
                    <td class="p-4 text-center font-black text-slate-400 text-xl align-top pt-5" id="op-selisih-${idx}">0</td>
                    <td class="p-4 pr-6 align-top pt-3"><input type="text" id="op-ket-${idx}" placeholder="Aman / Rusak" class="w-full border border-slate-200 p-2.5 rounded-xl text-xs font-bold outline-none focus:border-orange-500 bg-slate-50"></td>
                </tr>`; 
            });
        }
    } 
    
    // MUTASI STOK
    window.tempMutasiList = [];
    if(state.data.stok && state.data.stok.length > 0) { 
        state.data.stok.slice().reverse().forEach(m => { 
            let rawCabang = m.Cabang || 'Pusat';
            let mCabang = String(rawCabang).toUpperCase().trim();
            if (!allowAllStock && mCabang !== myCab) return;
            if (allowAllStock && fCab !== 'SEMUA' && mCabang !== fCab) return;
            let col = String(m.Jenis_Pergerakan).toUpperCase().includes('MASUK') ? 'text-emerald-500' : 'text-red-500'; 
            let prdMut = state.data.produk ? state.data.produk.find(p => String(p.ID_Produk) === String(m.ID_Produk)) : null;
            let imeiBadge = (prdMut && prdMut.Barcode && prdMut.Barcode !== '-') ? `<span class="text-[9px] bg-indigo-50 text-indigo-700 border border-indigo-200 px-1.5 py-0.5 rounded font-mono font-bold mr-1">IMEI: ${escapeHtml(prdMut.Barcode)}</span>` : '';
            let warnaBadge = (prdMut && prdMut.Warna && prdMut.Warna !== '-') ? `<span class="text-[9px] bg-amber-50 text-amber-700 border border-amber-200 px-1.5 py-0.5 rounded font-bold"><i class="fa-solid fa-palette mr-1"></i>${escapeHtml(prdMut.Warna)}</span>` : '';
            let prdLabelMut = prdMut
                ? `<p class="font-bold text-slate-800">${escapeHtml(prdMut.Nama_Produk)}</p><div class="mt-1 flex flex-wrap items-center gap-1"><span class="text-[9px] font-mono text-slate-400">${escapeHtml(m.ID_Produk)}</span> ${imeiBadge}${warnaBadge}</div>`
                : `<p class="font-bold text-slate-800">${escapeHtml(m.ID_Produk)}</p>`;
            let mutIdx = window.tempMutasiList.length;
            window.tempMutasiList.push({ mutasi: m, produk: prdMut });
            let ketUp = String(m.Keterangan || '').toUpperCase();
            let jenisUp = String(m.Jenis_Pergerakan || '').toUpperCase();
            let isTransferRow = ketUp.includes('TRANSFER') || ketUp.includes('PINDAH') || ketUp.includes('CABANG') || jenisUp.includes('TRANSFER');
            let btnSjMut = isTransferRow
                ? `<button onclick="cetakSuratJalanDariMutasi(${mutIdx})" class="bg-indigo-50 hover:bg-indigo-600 text-indigo-600 hover:text-white border border-indigo-200 px-2.5 py-1.5 rounded-lg text-[10px] font-extrabold transition inline-flex items-center gap-1" title="Print Surat Jalan (IMEI & Warna)"><i class="fa-solid fa-print"></i> Print SJ</button>`
                : `<span class="text-[10px] text-slate-300">-</span>`;
            hM += `<tr class="hover:bg-slate-50 transition"><td class="p-4 pl-6 text-xs text-slate-400 font-bold">${String(m.Waktu).substring(0, 16)}<br><span class="text-[10px] text-blue-500 uppercase"><i class="fa-solid fa-store mr-1"></i>${escapeHtml(rawCabang)}</span></td><td class="p-4">${prdLabelMut}</td><td class="p-4 font-black ${col}">${escapeHtml(m.Jenis_Pergerakan)} <span class="bg-slate-100 px-2 py-1 rounded text-slate-600 ml-2 border border-slate-200 font-mono">${m.Jumlah}</span></td><td class="p-4 text-xs text-slate-500 font-bold">${escapeHtml(m.Keterangan)}</td><td class="p-4 pr-6 text-center">${btnSjMut}</td></tr>`; 
        }); 
    } 
    
    let elS = document.getElementById('tabel-pantau-body'); if(elS) elS.innerHTML = hS || `<tr><td colspan="3" class="p-8 text-center text-slate-400 font-bold">Tidak ada data untuk gudang/filter ini.</td></tr>`; 
    let elM = document.getElementById('tabel-mutasi-body'); if(elM) elM.innerHTML = hM || `<tr><td colspan="5" class="p-8 text-center text-slate-400 font-bold">Belum ada mutasi di gudang ini.</td></tr>`; 
    let elO = document.getElementById('tabel-opname-body'); if(elO) elO.innerHTML = hO || `<tr><td colspan="6" class="p-8 text-center text-slate-400 font-bold">Pilih kategori atau tidak ada data yang cocok.</td></tr>`; 
    
    hitungTotalOpname();
}

function hitungSelisih(id) { 
    let sys = parseFloat(document.getElementById('op-sys-'+id).innerText) || 0; 
    let fsk = parseFloat(document.getElementById('op-fisik-'+id).value) || 0; 
    let selisih = fsk - sys; 
    let el = document.getElementById('op-selisih-'+id); 
    el.innerText = selisih > 0 ? '+'+selisih : selisih; 
    el.className = `p-4 text-center font-black text-lg ${selisih === 0 ? 'text-slate-400' : (selisih > 0 ? 'text-emerald-500' : 'text-red-500')}`; 
    hitungTotalOpname(); // Kalkulasi real-time saat ngetik
}

// FUNGSI BARU: MENGHITUNG TOTAL QTY
function hitungTotalOpname() {
    let tSys = 0; let tFsk = 0;
    document.querySelectorAll('[id^="op-sys-"]').forEach(el => tSys += (parseFloat(el.innerText) || 0));
    document.querySelectorAll('[id^="op-fisik-"]').forEach(el => tFsk += (parseFloat(el.value) || 0));
    let tSel = tFsk - tSys;
    
    let eSys = document.getElementById('op-total-sys');
    let eFsk = document.getElementById('op-total-fsk');
    let eSel = document.getElementById('op-total-selisih');
    
    if(eSys) eSys.innerText = tSys;
    if(eFsk) eFsk.innerText = tFsk;
    if(eSel) {
        eSel.innerText = tSel > 0 ? '+' + tSel : tSel;
        eSel.className = `p-4 text-center font-black text-lg ${tSel === 0 ? 'text-slate-400' : (tSel > 0 ? 'text-emerald-500' : 'text-red-500')}`;
    }
}

function switchStokTab(tab, el) { 
    ['pantau','mutasi','lacak','opname', 'transfer'].forEach(t => document.getElementById('stok-'+t).classList.add('hidden')); 
    el.parentElement.querySelectorAll('.tab-custom').forEach(e => e.classList.remove('active')); 
    document.getElementById('stok-'+tab).classList.remove('hidden'); 
    el.classList.add('active'); 
    if (tab === 'transfer') {
        renderKeranjangTransfer();
        renderRiwayatSuratJalan();
    }
}

async function simpanOpnameMassal() { 
    let payloadItems = []; 
    if(state.tempOpnameGroup && state.tempOpnameGroup.length > 0) { 
        state.tempOpnameGroup.forEach((g, idx) => { 
            let fisikEl = document.getElementById('op-fisik-'+idx);
            if(fisikEl) { 
                let fskTotal = parseFloat(fisikEl.value) || 0; 
                let sysTotal = g.Stok_Saat_Ini; 
                let ketEl = document.getElementById('op-ket-'+idx);
                let ket = ketEl ? ketEl.value || "Pengecekan Harian" : "Pengecekan Harian"; 
                let selisihTotal = fskTotal - sysTotal; 
                
                if(selisihTotal !== 0 || ket !== "Pengecekan Harian") { 
                    // LOGIKA DISTRIBUSI: Membagi selisih total ke dalam masing-masing IMEI
                    let sisaFsk = fskTotal;
                    for (let i = 0; i < g.Products.length; i++) {
                        let p = g.Products[i];
                        let orig = parseFloat(p.Stok_Saat_Ini) || 0;
                        let alloc = 0;

                        if (selisihTotal < 0) {
                            alloc = Math.min(orig, sisaFsk); // Kurangi sampai sisaFsk habis
                            sisaFsk -= alloc;
                        } else {
                            alloc = orig;
                            if (i === 0) alloc += selisihTotal; // Tumpuk kelebihan ke IMEI pertama
                            sisaFsk -= alloc;
                        }

                        let diff = alloc - orig;
                        if (diff !== 0 || ket !== "Pengecekan Harian") {
                            payloadItems.push({ 
                                id: p.ID_Produk, 
                                fisik: alloc, 
                                selisih: diff, 
                                keterangan: ket, 
                                cabang: p.Cabang || g.Cabang || state.cabang 
                            }); 
                        }
                    }
                } 
            }
        }); 
    } 
    if(payloadItems.length === 0) return showInlineNotif('info', 'Tidak ada selisih stok (Balance semua).'); 
    showInlineNotif('info', 'Menyimpan hasil Opname...'); 
    let res = await requestAPIWithAuth('prosesStokOpname', { items: payloadItems });
    if(res.status) { showInlineNotif('success', res.msg); syncDataLiveBackground(); } else { showInlineNotif('error', res.msg); } 
}

function cetakFormOpname() {
    if (!state.tempOpnameGroup || state.tempOpnameGroup.length === 0) { 
        return showInlineNotif('error', 'Tidak ada data produk yang cocok untuk dicetak!'); 
    }

    let namaToko = localStorage.getItem('sanstech_nama_toko') || "BLANGKON ERP";
    let filterEl = document.getElementById('stok-filter-cabang');
    let filterCabang = filterEl ? filterEl.value.toUpperCase().trim() : 'SEMUA';
    let allowAllStock = canViewAllStock();
    let myCab = String(state.cabang).toUpperCase().trim();
    
    let opKatEl = document.getElementById('opname-filter-kat');
    let namaKategori = opKatEl ? opKatEl.options[opKatEl.selectedIndex].text : 'Semua';

    let targetCabangName = !allowAllStock ? myCab : (filterCabang === 'SEMUA' ? 'Semua Cabang' : filterCabang);
    if(targetCabangName !== 'Semua Cabang' && targetCabangName !== 'PUSAT') { namaToko += " - " + targetCabangName; }

    let iframe = document.getElementById('print-iframe'); 
    let doc = iframe.contentWindow.document; 
    
    let html = `<html><head><title>Form Stok Opname</title><style>
        @page { size: A4; margin: 15mm; }
        body { font-family: Arial, sans-serif; color: black; font-size: 11px; padding: 0; margin: 0; }
        h2 { text-align: center; margin-bottom: 5px; text-transform: uppercase; font-size: 16px; }
        .info { margin-bottom: 15px; font-size: 12px; display: flex; justify-content: space-between; border-bottom: 2px solid #000; padding-bottom: 10px; }
        table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
        th, td { border: 1px solid #000; padding: 6px; text-align: left; vertical-align: top; }
        th { background-color: #f1f5f9; font-weight: bold; text-align: center; }
        .group-header { background-color: #e2e8f0; font-weight: bold; text-align: left; font-size: 12px; }
        .ttd-container { display: table; width: 100%; margin-top: 30px; }
        .ttd-box { display: table-cell; width: 33%; text-align: center; font-size: 12px; }
        .line { border-bottom: 1px solid #000; display: inline-block; width: 150px; margin-top: 50px; }
        .sn-box { display: inline-block; border: 1px solid #ccc; padding: 2px 4px; border-radius: 3px; margin: 2px; font-family: monospace; font-size: 9px; background-color: #fafafa; }
    </style></head><body>`;
    
    html += `<h2>FORM KERTAS KERJA STOK OPNAME FISIK</h2>`;
    html += `<div class="info">
        <div><b>Toko/Cabang:</b> ${namaToko}<br><b>Filter Kategori:</b> ${namaKategori}</div>
        <div style="text-align:right;"><b>Tanggal:</b> ${new Date().toLocaleString('id-ID')}<br><b>Dicetak Oleh:</b> ${state.user}</div>
    </div>`;
    
    html += `<table><thead><tr>
        <th width="5%">No</th>
        <th width="12%">Jml Unit/IMEI</th>
        <th width="38%">Nama Produk & Rincian IMEI</th>
        <th width="10%">Total Sistem</th>
        <th width="15%">Total Fisik Aktual</th>
        <th width="20%">Catatan Selisih</th>
    </tr></thead><tbody>`;
    
    let currentGroup = ""; let no = 1; let totalSysPrint = 0;
    
    // Looping data yang sudah digabungkan dari tempOpnameGroup
    state.tempOpnameGroup.forEach((g) => {
        let kat = String(g.Kategori || "LAINNYA").toUpperCase();
        let brand = String(g.Nama_Produk || "TANPA NAMA").trim().split(' ')[0].toUpperCase();
        let group = `KATEGORI: ${kat} | MEREK: ${brand}`;

        if(group !== currentGroup) {
            html += `<tr><td colspan="6" class="group-header">${group}</td></tr>`;
            currentGroup = group;
        }
        
        let idLabel = g.Products.length > 1 ? `<b>${g.Products.length} Unit</b>` : `<span style="font-size:9px;">${g.Products[0].ID_Produk}</span>`;

        // --- TAMBAHAN: PRINT IMEI ---
        let detailKertas = "";
        if(g.Products.length > 0) {
            g.Products.forEach(p => {
                let imei = p.Barcode && p.Barcode !== '-' ? p.Barcode : p.ID_Produk;
                let warna = p.Warna && p.Warna !== '-' ? ` (${p.Warna})` : '';
                detailKertas += `<span class="sn-box">${imei}${warna}</span>`;
            });
        }

        html += `<tr>
            <td style="text-align:center;">${no++}</td>
            <td style="text-align:center;">${idLabel}</td>
            <td>
                <b>${g.Nama_Produk}</b><br>
                <span style="font-size:9px; color:#555;">Satuan: ${g.Satuan}</span><br>
                <div style="margin-top:4px;">${detailKertas}</div>
            </td>
            <td style="text-align:center; font-weight:bold; font-size:14px;">${g.Stok_Saat_Ini}</td>
            <td></td>
            <td></td>
        </tr>`;
        
        // HITUNG TOTAL UNTUK CETAK KERTAS
        totalSysPrint += parseFloat(g.Stok_Saat_Ini) || 0;
    });
    
    // TAMBAHKAN BARIS TOTAL DI KERTAS CETAK
    html += `<tr>
        <td colspan="3" style="text-align:right; font-weight:bold; padding:8px;">TOTAL KESELURUHAN (QTY):</td>
        <td style="text-align:center; font-weight:bold; font-size:14px;">${totalSysPrint}</td>
        <td></td><td></td>
    </tr>`;
    
    html += `</tbody></table>`;
    html += `<div class="ttd-container"><div class="ttd-box">Dihitung Oleh (Checker),<br><span class="line"></span><br>Staff Gudang</div><div class="ttd-box">Diinput Oleh (Admin),<br><span class="line"></span><br>${state.user}</div><div class="ttd-box">Mengetahui,<br><span class="line"></span><br>Kepala Toko / SPV</div></div></body></html>`;
    
    doc.open(); doc.write(html); doc.close(); 
    setTimeout(() => { iframe.contentWindow.focus(); iframe.contentWindow.print(); }, 800);
}

function konfirmasiProsesTransferGudang() {
    let cbgTujuanEl = document.getElementById('tf-tujuan');
    let cbgTujuan = cbgTujuanEl ? cbgTujuanEl.value.trim() : "";
    if (!cbgTujuan) return showInlineNotif('error', 'Pilih Cabang Tujuan penerima terlebih dahulu!');
    if (!state.keranjangTransfer || state.keranjangTransfer.length === 0) {
        return showInlineNotif('error', 'Daftar barang transfer masih kosong! Pilih barang atau scan IMEI terlebih dahulu.');
    }

    // Validasi tidak ada barang yang dikirim ke cabang yang sama dengan cabang asalnya
    let sameBranchItem = state.keranjangTransfer.find(item => String(item.cabang_asal || state.cabang).toUpperCase().trim() === cbgTujuan.toUpperCase().trim());
    if (sameBranchItem) {
        return showInlineNotif('error', `Gagal! Barang '${sameBranchItem.nama}' sudah berada di cabang ${cbgTujuan}.`);
    }

    let totalBaris = state.keranjangTransfer.length;
    let totalUnit = state.keranjangTransfer.reduce((sum, item) => sum + (parseFloat(item.qty) || 0), 0);
    bukaModalConfirm(
        "Konfirmasi Transfer Cabang",
        `Yakin memindahkan ${totalBaris} baris barang/IMEI (Total ${totalUnit} Unit) ke cabang ${cbgTujuan}?`,
        "po",
        prosesTransferGudang
    );
}

async function prosesTransferGudang() {
    let cbgTujuanEl = document.getElementById('tf-tujuan');
    let cbgTujuan = cbgTujuanEl ? cbgTujuanEl.value.trim() : "";
    if (!cbgTujuan) return showInlineNotif('error', 'Pilih Cabang Tujuan terlebih dahulu!');
    if (!state.keranjangTransfer || state.keranjangTransfer.length === 0) {
        return showInlineNotif('error', 'Daftar barang transfer masih kosong!');
    }

    // Validasi stok terbaru sebelum eksekusi
    for (let item of state.keranjangTransfer) {
        let prd = state.data.produk.find(p => String(p.ID_Produk) === String(item.id_produk));
        if (!prd) return showInlineNotif('error', `Produk ${item.nama} tidak ditemukan di sistem!`);
        if (item.qty <= 0 || item.qty > parseFloat(prd.Stok_Saat_Ini)) {
            return showInlineNotif('error', `Stok ${item.nama} (${item.barcode !== '-' ? item.barcode : item.id_produk}) tidak mencukupi! Sisa: ${prd.Stok_Saat_Ini}`);
        }
        if (String(item.cabang_asal || prd.Cabang || state.cabang).toUpperCase().trim() === cbgTujuan.toUpperCase().trim()) {
            return showInlineNotif('error', `Barang ${item.nama} sudah berada di cabang ${cbgTujuan}!`);
        }
    }

    let btn = document.getElementById('btn-tf');
    let oriBtnHtml = btn ? btn.innerHTML : '';
    if (btn) {
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-2"></i> Memproses Transfer...`;
        btn.disabled = true;
    }

    let loader = document.getElementById('global-loader');
    let itemsToProcess = [...state.keranjangTransfer];
    if (loader) {
        let pList = loader.querySelectorAll('p');
        if (pList[0]) pList[0].innerText = "MEMPROSES TRANSFER CABANG...";
        if (pList[1]) pList[1].innerText = `Memindahkan 0 dari ${itemsToProcess.length} barang ke ${cbgTujuan}...`;
        loader.classList.replace('hidden', 'flex');
    }

    let berhasilItems = [];
    let gagalItems = [];
    let lastErrorMsg = "";

    for (let i = 0; i < itemsToProcess.length; i++) {
        let item = itemsToProcess[i];
        if (loader) {
            let pList = loader.querySelectorAll('p');
            if (pList[1]) pList[1].innerText = `Memindahkan (${i + 1}/${itemsToProcess.length}): ${item.nama} ${item.barcode !== '-' ? '[' + item.barcode + ']' : ''}...`;
        }

        let payload = {
            id_produk: item.id_produk,
            qty: item.qty,
            cabang_asal: item.cabang_asal || state.cabang,
            cabang_tujuan: cbgTujuan
        };

        let res = await requestAPIWithAuth('prosesTransferCabang', payload);
        if (res && res.status) {
            berhasilItems.push({ ...item });
            // Update stok lokal secara instan agar sinkron sebelum penarikan background selesai
            let prdIdx = state.data.produk.findIndex(p => String(p.ID_Produk) === String(item.id_produk));
            if (prdIdx > -1) {
                state.data.produk[prdIdx].Stok_Saat_Ini = Math.max(0, (parseFloat(state.data.produk[prdIdx].Stok_Saat_Ini) || 0) - item.qty);
            }
        } else {
            gagalItems.push(item);
            lastErrorMsg = (res && res.msg) ? res.msg : "Gagal transfer item";
        }
    }

    if (loader) loader.classList.replace('flex', 'hidden');
    if (btn) {
        btn.innerHTML = oriBtnHtml || `<i class="fa-solid fa-paper-plane"></i> Proses Pindah Gudang Sekarang`;
        btn.disabled = false;
    }

    // Sisakan hanya item yang gagal (jika ada) di keranjang
    state.keranjangTransfer = gagalItems;
    renderKeranjangTransfer();
    filterListTf();

    if (berhasilItems.length > 0) {
        let totalUnitBerhasil = berhasilItems.reduce((sum, x) => sum + (parseFloat(x.qty) || 0), 0);
        let catatanEl = document.getElementById('tf-catatan');
        let catatanSj = catatanEl ? catatanEl.value.trim() : '';
        let autoPrintEl = document.getElementById('tf-auto-print');
        let shouldAutoPrint = autoPrintEl ? autoPrintEl.checked : true;

        let sjBaru = {
            id_sj: "SJ-" + new Date().getTime().toString().slice(-6),
            waktu: new Date().toLocaleString('id-ID'),
            oleh: state.user,
            catatan: catatanSj,
            cabang_asal: [...new Set(berhasilItems.map(x => x.cabang_asal))].join(', '),
            cabang_tujuan: cbgTujuan,
            items: berhasilItems,
            total_unit: totalUnitBerhasil
        };
        window.lastTransferReceipt = sjBaru;
        simpanRiwayatSuratJalanLokal(sjBaru);
        if (catatanEl) catatanEl.value = '';

        let btnSj = document.getElementById('btn-cetak-sj-tf');
        if (btnSj) btnSj.classList.replace('hidden', 'flex');
        let btnWaSj = document.getElementById('btn-wa-sj-tf');
        if (btnWaSj) btnWaSj.classList.replace('hidden', 'flex');
        renderRiwayatSuratJalan();

        if (gagalItems.length === 0) {
            showInlineNotif('success', `Berhasil memindahkan ${berhasilItems.length} baris barang (${totalUnitBerhasil} unit) ke ${cbgTujuan}!`);
        } else {
            showInlineNotif('info', `Selesai sebagian: ${berhasilItems.length} berhasil, ${gagalItems.length} gagal (${lastErrorMsg}).`);
        }
        syncDataLiveBackground(true);

        if (shouldAutoPrint) {
            setTimeout(() => { cetakSuratJalanTransfer(sjBaru, 'auto'); }, 350);
        }
    } else {
        showInlineNotif('error', `Gagal memproses transfer: ${lastErrorMsg}`);
    }
}

function renderRiwayatSuratJalan() {
    let wrap = document.getElementById('tf-riwayat-sj-list');
    if (!wrap) return;
    let list = getRiwayatSuratJalanLokal();
    if (list.length === 0) {
        wrap.innerHTML = `<div class="p-5 text-center text-xs font-bold text-slate-400">Belum ada Surat Jalan tersimpan. Lakukan transfer cabang di atas untuk otomatis membuat Surat Jalan lengkap dengan IMEI & Warna.</div>`;
        return;
    }
    let html = "";
    list.forEach((sj, idx) => {
        let previewItems = (sj.items || []).slice(0, 3).map(it => {
            let imei = (it.barcode && it.barcode !== '-') ? ` [${it.barcode}]` : '';
            let warna = (it.warna && it.warna !== '-') ? ` (${it.warna})` : '';
            return `<span class="inline-block bg-slate-100 border border-slate-200 text-slate-700 text-[10px] font-bold px-2 py-0.5 rounded-md mr-1 mb-1">${escapeHtml(it.nama)}${escapeHtml(warna)}${imei ? '<span class="font-mono text-indigo-600">' + escapeHtml(imei) + '</span>' : ''} ×${it.qty}</span>`;
        }).join('');
        let sisaCount = (sj.items || []).length > 3 ? `<span class="text-[10px] font-extrabold text-indigo-600">+${sj.items.length - 3} item lagi</span>` : '';

        html += `<div class="border border-slate-200 rounded-xl p-3.5 bg-slate-50/70 hover:bg-white transition flex flex-col md:flex-row justify-between md:items-center gap-3">
            <div class="flex-1">
                <div class="flex flex-wrap items-center gap-2 mb-1">
                    <span class="font-mono font-black text-xs text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-md">${escapeHtml(sj.id_sj)}</span>
                    <span class="text-[11px] font-extrabold text-slate-700">${escapeHtml(sj.cabang_asal)} <i class="fa-solid fa-arrow-right text-emerald-500 mx-1"></i> ${escapeHtml(sj.cabang_tujuan)}</span>
                    <span class="text-[10px] font-bold text-slate-400">${escapeHtml(sj.waktu)}</span>
                    <span class="text-[10px] font-black bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full">${sj.total_unit} Unit</span>
                </div>
                <div class="mt-1.5">${previewItems} ${sisaCount}</div>
            </div>
            <div class="flex flex-wrap gap-1.5 shrink-0">
                <button onclick="cetakSuratJalanDariRiwayat(${idx}, 'a4')" class="bg-slate-900 hover:bg-blue-700 text-white text-[11px] font-extrabold px-3 py-2 rounded-lg transition inline-flex items-center gap-1.5"><i class="fa-solid fa-print"></i> Print A4</button>
                <button onclick="cetakSuratJalanDariRiwayat(${idx}, 'bt')" class="bg-indigo-50 hover:bg-indigo-600 text-indigo-700 hover:text-white border border-indigo-200 text-[11px] font-extrabold px-3 py-2 rounded-lg transition inline-flex items-center gap-1.5"><i class="fa-brands fa-bluetooth"></i> Thermal</button>
                <button onclick="kirimWASuratJalan(${idx})" class="bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white border border-emerald-200 text-[11px] font-extrabold px-3 py-2 rounded-lg transition inline-flex items-center gap-1.5"><i class="fa-brands fa-whatsapp"></i> WA</button>
            </div>
        </div>`;
    });
    wrap.innerHTML = html;
}

function cetakSuratJalanDariRiwayat(idx, mode = 'a4') {
    let list = getRiwayatSuratJalanLokal();
    if (!list[idx]) return showInlineNotif('error', 'Data Surat Jalan tidak ditemukan!');
    cetakSuratJalanTransfer(list[idx], mode);
}

function cetakSuratJalanDariMutasi(mutIdx) {
    let entry = (window.tempMutasiList || [])[mutIdx];
    if (!entry || !entry.mutasi) return showInlineNotif('error', 'Data mutasi tidak ditemukan!');
    let m = entry.mutasi;
    let p = entry.produk;
    let ket = String(m.Keterangan || '');
    let tujuanMatch = ket.match(/(?:ke|tujuan|->|→)\s*([A-Za-z0-9\s\-_]+)/i);
    let cabangTujuan = tujuanMatch ? tujuanMatch[1].trim() : '-';
    let sjObj = {
        id_sj: "SJ-M" + String(m.ID_Stok || new Date().getTime()).slice(-6),
        waktu: String(m.Waktu || new Date().toLocaleString('id-ID')).substring(0, 19),
        oleh: state.user,
        catatan: ket,
        cabang_asal: m.Cabang || 'Pusat',
        cabang_tujuan: cabangTujuan,
        total_unit: Math.abs(parseFloat(m.Jumlah) || 1),
        items: [{
            id_produk: m.ID_Produk,
            nama: p ? p.Nama_Produk : m.ID_Produk,
            kategori: p ? (p.Kategori || 'Umum') : '-',
            barcode: (p && p.Barcode && p.Barcode !== '-') ? p.Barcode : '-',
            warna: (p && p.Warna && p.Warna !== '-') ? p.Warna : '-',
            satuan: p ? (p.Satuan || 'Unit') : 'Unit',
            cabang_asal: m.Cabang || 'Pusat',
            qty: Math.abs(parseFloat(m.Jumlah) || 1)
        }]
    };
    cetakSuratJalanTransfer(sjObj, 'a4');
}

function kirimWASuratJalan(idx = null) {
    let list = getRiwayatSuratJalanLokal();
    let sj = (idx !== null && list[idx]) ? list[idx] : (window.lastTransferReceipt || list[0]);
    if (!sj || !sj.items || sj.items.length === 0) {
        return showInlineNotif('error', 'Belum ada Surat Jalan untuk dikirim!');
    }
    let namaToko = localStorage.getItem('sanstech_nama_toko') || "BLANGKON ERP";
    let teks = `*SURAT JALAN PERPINDAHAN BARANG*\n*${namaToko}*\n========================\nNo. SJ: ${sj.id_sj}\nTanggal: ${sj.waktu}\nDari Gudang: *${sj.cabang_asal}*\nTujuan Cabang: *${sj.cabang_tujuan}*\nAdmin: ${sj.oleh}\n`;
    if (sj.catatan) teks += `Kurir/Catatan: ${sj.catatan}\n`;
    teks += `========================\n`;
    sj.items.forEach((it, i) => {
        let imei = (it.barcode && it.barcode !== '-') ? it.barcode : it.id_produk;
        let warna = (it.warna && it.warna !== '-') ? it.warna : '-';
        teks += `${i + 1}. *${it.nama}* (${it.qty} ${it.satuan || 'Unit'})\n   • IMEI/SN: ${imei}\n   • Warna: ${warna}\n`;
    });
    teks += `========================\n*TOTAL UNIT DIKIRIM: ${sj.total_unit} Unit*\nMohon dicek kesesuaian fisik, IMEI & warna saat diterima.`;
    window.open(`https://wa.me/?text=${encodeURIComponent(teks)}`, '_blank');
}

async function cetakSuratJalanTransfer(sjOverride = null, forceMode = 'auto') {
    let list = getRiwayatSuratJalanLokal();
    let sj = sjOverride || window.lastTransferReceipt || list[0];
    if (!sj || !sj.items || sj.items.length === 0) {
        return showInlineNotif('error', 'Belum ada riwayat transfer cabang untuk dicetak!');
    }

    let namaToko = localStorage.getItem('sanstech_nama_toko') || "BLANGKON ERP";
    let alamatToko = localStorage.getItem('sanstech_alamat_toko') || "Sistem Manajemen Distribusi & Multi-Cabang";

    if (forceMode === 'bt' && !btCharacteristic) {
        return showInlineNotif('error', 'Printer Bluetooth belum terkoneksi! Klik tombol Connect BT di kanan atas terlebih dahulu.');
    }

    if ((forceMode === 'bt' || forceMode === 'auto') && btCharacteristic) {
        let strukSingle = `\n${namaToko}\nSURAT JALAN PERPINDAHAN BARANG\n--------------------------------\nNo SJ : ${sj.id_sj}\nTgl   : ${sj.waktu}\nAsal  : ${sj.cabang_asal}\nTujuan: ${sj.cabang_tujuan}\nAdmin : ${sj.oleh}\n`;
        if (sj.catatan) strukSingle += `Kurir : ${sj.catatan}\n`;
        strukSingle += `--------------------------------\n`;
        sj.items.forEach((item, idx) => {
            let imeiVal = (item.barcode && item.barcode !== '-') ? item.barcode : item.id_produk;
            let warnaVal = (item.warna && item.warna !== '-') ? item.warna : '-';
            strukSingle += `${idx + 1}. ${item.nama} (${item.qty} ${item.satuan || 'Unit'})\n`;
            strukSingle += `   IMEI  : ${imeiVal}\n`;
            strukSingle += `   Warna : ${warnaVal}\n`;
        });
        strukSingle += `--------------------------------\nTOTAL KIRIM: ${sj.total_unit} Unit\nPengirim: ______ Penerima: _____\n--------------------------------\n\n`;
        let teksGanda = strukSingle + `- - - - - (Potong) - - - - -\n` + strukSingle + `\n\n`;
        let ok = await cetakStrukBluetooth(teksGanda);
        if (ok) {
            showInlineNotif('success', 'Surat Jalan (IMEI & Warna) Tercetak 2 Copy via Bluetooth!');
            return;
        }
    }

    let iframe = document.getElementById('print-iframe');
    let doc = iframe.contentWindow.document;

    let rowsHtml = "";
    sj.items.forEach((item, i) => {
        let imeiText = (item.barcode && item.barcode !== '-') ? item.barcode : '-';
        let warnaText = (item.warna && item.warna !== '-') ? item.warna : '-';
        rowsHtml += `<tr>
            <td style="text-align:center;font-weight:bold;">${i + 1}</td>
            <td><b>${escapeHtml(item.nama)}</b><br><span style="font-size:10px;color:#555;">Kategori: ${escapeHtml(item.kategori || '-')} | ID: ${escapeHtml(item.id_produk || '-')}</span></td>
            <td style="font-family:'Courier New',monospace;font-weight:bold;font-size:11.5px;letter-spacing:0.3px;">${escapeHtml(imeiText)}</td>
            <td style="text-align:center;font-weight:bold;">${escapeHtml(warnaText)}</td>
            <td style="text-align:center;">${escapeHtml(item.cabang_asal || '-')}</td>
            <td style="text-align:center;font-weight:bold;">${item.qty} ${escapeHtml(item.satuan || 'Unit')}</td>
        </tr>`;
    });

    let totalTipe = new Set(sj.items.map(x => String(x.nama || '').trim().toUpperCase())).size;

    let html = `<html><head><title>Surat Jalan ${escapeHtml(sj.id_sj)}</title><style>
        @page { size: A4; margin: 14mm; }
        body { font-family: 'Segoe UI', Arial, sans-serif; color: #0f172a; font-size: 11.5px; margin: 0; padding: 0; }
        .kop { display: flex; justify-content: space-between; align-items: center; border-bottom: 3px double #0f172a; padding-bottom: 12px; margin-bottom: 14px; }
        .kop-left { display: flex; align-items: center; gap: 12px; }
        .kop-left img { width: 48px; height: 48px; object-fit: contain; }
        .kop-title { font-size: 18px; font-weight: 900; letter-spacing: 0.5px; margin: 0; text-transform: uppercase; }
        .kop-sub { font-size: 10.5px; color: #475569; margin: 2px 0 0 0; }
        .badge-sj { text-align: right; }
        .badge-sj .doc-name { font-size: 15px; font-weight: 900; color: #1d4ed8; letter-spacing: 1px; text-transform: uppercase; }
        .badge-sj .doc-no { font-family: monospace; font-size: 12px; font-weight: 800; background: #eff6ff; border: 1px solid #bfdbfe; padding: 3px 8px; border-radius: 6px; display: inline-block; margin-top: 4px; }
        .meta-grid { display: table; width: 100%; border: 1px solid #cbd5e1; border-radius: 8px; margin-bottom: 14px; background: #f8fafc; }
        .meta-cell { display: table-cell; width: 50%; padding: 10px 14px; vertical-align: top; line-height: 1.65; }
        table { width: 100%; border-collapse: collapse; margin-bottom: 16px; }
        th, td { border: 1px solid #334155; padding: 7px 8px; text-align: left; vertical-align: middle; }
        th { background: #0f172a; color: #ffffff; text-align: center; font-weight: 800; font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.5px; }
        tbody tr:nth-child(even) { background: #f8fafc; }
        tfoot td { background: #eff6ff; font-weight: 900; font-size: 12px; }
        .note-box { border: 1px dashed #64748b; padding: 8px 12px; border-radius: 6px; font-size: 10.5px; color: #334155; margin-bottom: 24px; background: #fffbeb; }
        .ttd { display: table; width: 100%; margin-top: 26px; }
        .ttd-col { display: table-cell; width: 33.3%; text-align: center; font-size: 11px; }
        .line { display: inline-block; width: 155px; border-bottom: 1px solid #0f172a; margin-top: 58px; margin-bottom: 4px; }
    </style></head><body>
        <div class="kop">
            <div class="kop-left">
                <img src="logo1.png" onerror="this.style.display='none'">
                <div>
                    <h1 class="kop-title">${escapeHtml(namaToko)}</h1>
                    <p class="kop-sub">${escapeHtml(alamatToko)}</p>
                </div>
            </div>
            <div class="badge-sj">
                <div class="doc-name">SURAT JALAN BARANG</div>
                <div class="doc-no">NO: ${escapeHtml(sj.id_sj)}</div>
            </div>
        </div>
        <div class="meta-grid">
            <div class="meta-cell">
                <b>Dari Gudang (Asal):</b> ${escapeHtml(sj.cabang_asal)}<br>
                <b>Tujuan Cabang (Penerima):</b> <span style="font-size:13px;font-weight:900;color:#1d4ed8;">${escapeHtml(sj.cabang_tujuan)}</span>
            </div>
            <div class="meta-cell" style="text-align:right;">
                <b>Tanggal / Waktu:</b> ${escapeHtml(sj.waktu)}<br>
                <b>Diproses Oleh:</b> ${escapeHtml(sj.oleh)}${sj.catatan ? '<br><b>Kurir / Catatan:</b> ' + escapeHtml(sj.catatan) : ''}
            </div>
        </div>
        <table>
            <thead>
                <tr>
                    <th width="5%">No</th>
                    <th width="31%">Nama Produk / Tipe</th>
                    <th width="25%">IMEI / Serial Number</th>
                    <th width="14%">Warna</th>
                    <th width="13%">Gudang Asal</th>
                    <th width="12%">Qty Kirim</th>
                </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
            <tfoot>
                <tr>
                    <td colspan="5" style="text-align:right;">TOTAL PENGIRIMAN (${totalTipe} Tipe • ${sj.items.length} Baris/IMEI):</td>
                    <td style="text-align:center;font-size:13.5px;color:#1d4ed8;">${sj.total_unit} Unit</td>
                </tr>
            </tfoot>
        </table>
        <div class="note-box">
            <b>Perhatian:</b> Harap periksa kelengkapan fisik unit, kecocokan <b>Nomor IMEI / Serial Number</b>, dan <b>Warna</b> pada saat serah terima barang. Tanda tangan di bawah menyatakan barang telah diterima dengan baik dan lengkap.
        </div>
        <div class="ttd">
            <div class="ttd-col">Diserahkan Oleh (Gudang Asal),<br><span class="line"></span><br><b>${escapeHtml(sj.oleh)}</b></div>
            <div class="ttd-col">Kurir / Pengirim,<br><span class="line"></span><br><b>${escapeHtml(sj.catatan || '( ........................ )')}</b></div>
            <div class="ttd-col">Diterima Oleh (${escapeHtml(sj.cabang_tujuan)}),<br><span class="line"></span><br><b>( ........................ )</b></div>
        </div>
    </body></html>`;

    doc.open(); doc.write(html); doc.close();
    setTimeout(() => { iframe.contentWindow.focus(); iframe.contentWindow.print(); }, 500);
}

function lacakImeiBarang() { 
  let val = document.getElementById('input-lacak-imei').value.trim(); 
  if(!val) return showInlineNotif('error', "Masukkan Barcode / IMEI!"); 
  let valLow = val.toLowerCase();
  let prdList = state.data.produk.filter(x => String(x.Barcode || '').trim().toLowerCase() === valLow || String(x.ID_Produk || '').trim().toLowerCase() === valLow); 
  let prd = prdList.find(x => parseFloat(x.Stok_Saat_Ini) > 0) || prdList[0];
  if(!prd) { document.getElementById('hasil-lacak-imei').innerHTML = `<p class="text-center text-red-500 font-bold p-4 bg-red-50 rounded-xl border border-red-200">Data IMEI tidak ditemukan di sistem!</p>`; document.getElementById('hasil-lacak-imei').classList.remove('hidden'); return; } 
  let allMatchIds = new Set(prdList.map(x => String(x.ID_Produk)));
  let history = state.data.stok ? state.data.stok.filter(x => allMatchIds.has(String(x.ID_Produk))) : []; 
  let html = ` <div class="text-center mb-4 border-b pb-4"> <h4 class="font-black text-slate-800 text-lg mb-2">Hasil Lacak:<br><span class="text-blue-600">${escapeHtml(prd.Nama_Produk)}</span></h4> <div class="inline-block bg-blue-50 border border-blue-200 px-4 py-2 rounded-xl mt-1 shadow-sm text-left"> <p class="text-xs font-bold text-blue-700 mb-1"><i class="fa-solid fa-barcode mr-2"></i>IMEI / ID: <span class="font-black font-mono">${escapeHtml(prd.Barcode && prd.Barcode !== '-' ? prd.Barcode : prd.ID_Produk)}</span></p> <p class="text-xs font-bold text-blue-700 mb-1"><i class="fa-solid fa-location-dot mr-2"></i>Posisi Saat Ini: <span class="font-black uppercase">${escapeHtml(prd.Cabang || 'Pusat')}</span></p> <p class="text-xs font-bold text-blue-700"><i class="fa-solid fa-box mr-2"></i>Sisa Stok Aktual: <span class="font-black">${prd.Stok_Saat_Ini} ${escapeHtml(prd.Satuan || '')}</span></p> </div> </div>`; 
  if(history.length === 0) { html += `<p class="text-center text-slate-500 font-bold bg-slate-50 p-4 rounded-xl">Belum ada riwayat pergerakan.</p>`; } else { history.slice().reverse().forEach(h => { let isOut = parseFloat(h.Jumlah) < 0; let icon = isOut ? '<i class="fa-solid fa-arrow-up-right-from-square text-red-500"></i>' : '<i class="fa-solid fa-arrow-down-to-bracket text-emerald-500"></i>'; html += ` <div class="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex items-center gap-4 mb-3 hover:bg-slate-50 transition"> <div class="w-10 h-10 rounded-full bg-slate-50 border border-slate-100 flex items-center justify-center text-xl shrink-0">${icon}</div> <div class="flex-1"> <p class="font-bold text-sm text-slate-800">${escapeHtml(h.Keterangan)}</p> <div class="flex items-center gap-2 mt-1.5 flex-wrap"> <span class="bg-slate-100 text-slate-600 text-[10px] px-2 py-0.5 rounded border border-slate-200 font-black uppercase"><i class="fa-solid fa-store mr-1 text-slate-400"></i> ${escapeHtml(h.Cabang || 'Pusat')}</span> <p class="text-[10px] font-bold text-slate-400">${String(h.Waktu).substring(0,16)}</p> </div> </div> <div class="text-right font-black text-xl ${isOut?'text-red-500':'text-emerald-500'}">${h.Jumlah>0?'+'+h.Jumlah:h.Jumlah}</div> </div>`; }); } 
  document.getElementById('hasil-lacak-imei').innerHTML = html; document.getElementById('hasil-lacak-imei').classList.remove('hidden'); 
}

// ====================================================================
// VIEW & FUNGSI: DATA PELANGGAN
// ====================================================================
function viewPelanggan() { 
  return `
  <div class="bg-white p-6 rounded-2xl shadow-sm border border-slate-100 flex flex-col h-full relative">
    <div class="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 gap-4">
      <h3 class="font-black text-lg text-slate-800">Database Pelanggan</h3>
      
      <!-- TAMBAHAN: SEARCH BAR PELANGGAN -->
      <div class="relative w-full md:w-64">
         <i class="fa-solid fa-search absolute left-3 top-3 text-slate-400"></i>
         <input type="text" id="plg-search-db" onkeyup="filterPelangganUI()" class="w-full border border-slate-200 p-2 pl-9 rounded-lg text-sm font-bold outline-none focus:border-cyan-500 bg-white shadow-sm" placeholder="Cari Nama / ID...">
      </div>

      <div class="flex items-center gap-2">
          <button onclick="exportDataCSV('pelanggan')" class="bg-emerald-50 text-emerald-600 hover:bg-emerald-500 hover:text-white font-bold p-2.5 rounded-xl shadow-sm transition" title="Export Excel"><i class="fa-solid fa-file-excel"></i></button>
          <button onclick="bukaFormRelasi('PELANGGAN')" class="bg-cyan-600 hover:bg-cyan-700 text-white font-bold px-5 py-2.5 rounded-xl shadow-md transition text-sm flex items-center"><i class="fa-solid fa-plus mr-2"></i>Pelanggan Baru</button>
      </div>
    </div>
    
    <div id="form-wrap-plg" class="hidden bg-slate-50 p-5 rounded-2xl border border-cyan-100 mb-6 relative shadow-sm">
      <h4 class="font-black text-cyan-700 mb-4 pb-2 border-b border-cyan-200">Tambah Pelanggan Baru</h4>
      <div id="plg-inline-notif" class="hidden text-xs font-bold p-3 rounded-lg mb-4 border block"></div>
      
      <p class="text-xs font-bold text-slate-400 mb-2 uppercase border-b border-slate-200 pb-1">Data Utama</p>
      <div class="grid grid-cols-1 md:grid-cols-4 gap-4 mb-4">
        <div class="md:col-span-2"><label class="text-[10px] font-bold text-slate-500 uppercase">Nama Lengkap *</label><input type="text" id="plg-nm" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold bg-white outline-none focus:border-cyan-500"></div>
        <div class="md:col-span-1"><label class="text-[10px] font-bold text-slate-500 uppercase">No Handphone / WA *</label><input type="text" id="plg-hp" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold bg-white outline-none focus:border-cyan-500"></div>
        <div class="md:col-span-1"><label class="text-[10px] font-bold text-slate-500 uppercase">Grup Pelanggan</label>
            <select id="plg-grup" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold bg-white outline-none focus:border-cyan-500">
                <option value="UMUM">UMUM</option>
                <option value="RESELLER">RESELLER</option>
                <option value="GROSIR">GROSIR</option>
                <option value="VIP">VIP</option>
            </select>
        </div>
      </div>

      <p class="text-xs font-bold text-slate-400 mb-2 uppercase border-b border-slate-200 pb-1">Data Domisili / Alamat</p>
      <div class="grid grid-cols-1 md:grid-cols-4 gap-4 mb-5">
        <div class="md:col-span-1"><label class="text-[10px] font-bold text-slate-500 uppercase">Provinsi</label><input type="text" id="plg-provinsi" placeholder="Cth: Jawa Tengah" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold bg-white outline-none focus:border-cyan-500"></div>
        <div class="md:col-span-1"><label class="text-[10px] font-bold text-slate-500 uppercase">Kota / Kabupaten</label><input type="text" id="plg-kota" placeholder="Cth: Semarang" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold bg-white outline-none focus:border-cyan-500"></div>
        <div class="md:col-span-1"><label class="text-[10px] font-bold text-slate-500 uppercase">Kecamatan</label><input type="text" id="plg-kecamatan" placeholder="Cth: Banyumanik" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold bg-white outline-none focus:border-cyan-500"></div>
        <div class="md:col-span-1"><label class="text-[10px] font-bold text-slate-500 uppercase">Kelurahan</label><input type="text" id="plg-kelurahan" placeholder="Cth: Srondol Wetan" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold bg-white outline-none focus:border-cyan-500"></div>
        <div class="md:col-span-4"><label class="text-[10px] font-bold text-slate-500 uppercase">Jalan / Detail Alamat</label><textarea id="plg-jalan" rows="2" placeholder="Cth: Jl. Merdeka Raya No.45 RT 01 RW 02" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold bg-white outline-none focus:border-cyan-500"></textarea></div>
      </div>

      <div class="flex gap-2">
        <button onclick="simpanRelasi('PELANGGAN')" id="btn-submit-plg" class="bg-cyan-600 text-white font-bold px-6 py-2.5 rounded-lg text-sm shadow hover:bg-cyan-700 transition">Simpan Data Pelanggan</button>
        <button onclick="document.getElementById('form-wrap-plg').classList.add('hidden')" class="bg-slate-200 text-slate-600 font-bold px-6 py-2.5 rounded-lg text-sm hover:bg-slate-300 transition">Batal</button>
      </div>
    </div>
    
    <div class="flex-1 overflow-auto rounded-xl border border-slate-200 bg-white">
      <table class="w-full text-left min-w-[800px]">
        <thead class="bg-slate-100 text-[10px] text-slate-500 font-black uppercase tracking-wider sticky top-0 z-10 shadow-sm">
          <tr><th class="p-4 pl-6">ID & Nama</th><th class="p-4">Kontak & Lokasi</th><th class="p-4">Poin & Piutang</th><th class="p-4 pr-6 text-center">Aksi</th></tr>
        </thead>
        <tbody id="tabel-pelanggan-ui" class="divide-y divide-slate-100 text-sm font-bold text-slate-700"></tbody>
      </table>
    </div>
  </div>

  <div id="modal-riwayat-plg" class="fixed inset-0 bg-black/60 z-[105] hidden items-center justify-center p-5">
     <div class="bg-white p-6 rounded-2xl w-full max-w-lg shadow-2xl flex flex-col max-h-[80vh]">
       <div class="flex justify-between items-center mb-4 border-b pb-2">
         <h3 class="font-black text-lg text-blue-700" id="riwayat-plg-title">Riwayat Pembelian</h3>
         <button onclick="document.getElementById('modal-riwayat-plg').classList.replace('flex','hidden')" class="text-red-500 hover:text-red-700"><i class="fa-solid fa-xmark text-xl"></i></button>
       </div>
       <div class="flex-1 overflow-y-auto mb-4 pr-2" id="riwayat-plg-body"></div>
     </div>
  </div>
  `; 
}

function filterPelangganUI() { 
    let searchEl = document.getElementById('plg-search-db');
    let searchVal = searchEl ? searchEl.value.toLowerCase().trim() : '';
    let html = ""; 
    
    if(state.data.pelanggan && state.data.pelanggan.length > 0) { 
        let filteredData = state.data.pelanggan.filter(p => {
            if(!searchVal) return true;
            return String(p.Nama_Pelanggan).toLowerCase().includes(searchVal) || 
                   String(p.ID_Pelanggan).toLowerCase().includes(searchVal) ||
                   String(p.No_HP).toLowerCase().includes(searchVal);
        });

        if(filteredData.length === 0) {
            html = `<tr><td colspan="4" class="p-10 text-center text-slate-400 font-bold">Pelanggan tidak ditemukan.</td></tr>`;
        } else {
            filteredData.forEach(p => { 
                let grupBadge = p.Grup_Pelanggan ? p.Grup_Pelanggan : 'UMUM';
                let grupClass = grupBadge === 'VIP' ? 'bg-purple-100 text-purple-600 border-purple-200' : (grupBadge === 'RESELLER' ? 'bg-blue-100 text-blue-600 border-blue-200' : (grupBadge === 'GROSIR' ? 'bg-orange-100 text-orange-600 border-orange-200' : 'bg-slate-100 text-slate-600 border-slate-200'));
                
                html += `<tr class="hover:bg-slate-50 transition">
                    <td class="p-4 pl-6"><p class="font-bold text-slate-800">${p.Nama_Pelanggan}</p><div class="flex items-center gap-2 mt-1"><span class="text-[10px] font-mono text-cyan-600 bg-cyan-50 px-1.5 py-0.5 rounded font-black border border-cyan-100">${p.ID_Pelanggan}</span><span class="text-[9px] px-1.5 py-0.5 rounded font-black border uppercase ${grupClass}">${grupBadge}</span></div></td>
                    <td class="p-4 text-sm text-slate-600"><i class="fa-solid fa-phone text-slate-400 text-[10px] mr-1"></i> ${p.No_HP||'-'}<br><span class="text-[10px] text-slate-400"><i class="fa-solid fa-map-location-dot mr-1"></i> ${p.Alamat||'-'}</span></td>
                    <td class="p-4"><p class="text-emerald-600 font-black"><i class="fa-solid fa-star text-yellow-400 mr-1"></i> ${p.Poin_Member||0} Poin</p><p class="text-xs text-red-500 font-bold mt-1">Piutang: ${formatRp(p.Piutang||0)}</p></td>
                    <td class="p-4 pr-6 text-center"><button onclick="lihatRiwayatPelanggan('${p.ID_Pelanggan}')" class="bg-blue-50 text-blue-600 px-3 py-1.5 rounded-lg text-xs font-bold hover:bg-blue-600 hover:text-white transition shadow-sm border border-blue-100"><i class="fa-solid fa-clock-rotate-left mr-1"></i> Riwayat</button></td>
                </tr>`; 
            }); 
        }
    } else {
        html = `<tr><td colspan="4" class="p-10 text-center text-slate-400 font-bold">Data Pelanggan Kosong</td></tr>`;
    }
    let el = document.getElementById('tabel-pelanggan-ui'); 
    if(el) el.innerHTML = html; 
}
function bukaFormRelasi(tipe) { 
    let pref = tipe === 'PELANGGAN' ? 'plg' : 'sup'; 
    document.getElementById('form-wrap-'+pref).classList.remove('hidden'); 
    document.getElementById(pref+'-inline-notif').classList.add('hidden'); 
    
    if(tipe === 'PELANGGAN') {
        ['plg-nm', 'plg-hp', 'plg-jalan', 'plg-kelurahan', 'plg-kecamatan', 'plg-kota', 'plg-provinsi'].forEach(id => {
            if(document.getElementById(id)) document.getElementById(id).value = "";
        });
        document.getElementById('plg-grup').value = "UMUM";
    } else {
        ['sup-nm', 'sup-hp', 'sup-al'].forEach(id => {
            if(document.getElementById(id)) document.getElementById(id).value = ""; 
        });
    }
}

async function simpanRelasi(tipe) { 
    let pref = tipe === 'PELANGGAN' ? 'plg' : 'sup'; 
    let nm = document.getElementById(pref+'-nm').value.trim(); 
    let hp = document.getElementById(pref+'-hp').value.trim(); 
    let notif = document.getElementById(pref+'-inline-notif'); 
    
    if(!nm || !hp) { 
        notif.innerText="Nama dan Nomor HP Wajib Diisi!"; 
        notif.className="text-xs font-bold p-3 rounded-lg mb-4 bg-red-50 text-red-500 border border-red-100 block"; 
        return; 
    } 
    
    let btn = document.getElementById('btn-submit-'+pref); 
    btn.innerText = "Memproses..."; btn.disabled = true; 
    
    let obj = {};
    if (tipe === 'PELANGGAN') {
        let jalan = document.getElementById('plg-jalan').value.trim();
        let kel = document.getElementById('plg-kelurahan').value.trim();
        let kec = document.getElementById('plg-kecamatan').value.trim();
        let kota = document.getElementById('plg-kota').value.trim();
        let prov = document.getElementById('plg-provinsi').value.trim();
        
        let arrAlamat = [jalan, kel, kec, kota, prov].filter(val => val !== "");
        let alamatLengkap = arrAlamat.length > 0 ? arrAlamat.join(', ') : "-";

        obj = {
            Nama_Pelanggan: nm, 
            No_HP: hp, 
            Grup_Pelanggan: document.getElementById('plg-grup').value, 
            Alamat: alamatLengkap, 
            Poin_Member: 0, 
            Piutang: 0
        }; 
    } else {
        obj = {
            Nama_Supplier: nm, 
            Kontak: hp, 
            Alamat: document.getElementById('sup-al').value.trim() || "-", 
            Hutang: 0
        };
    } 
    
    let res = await requestAPIWithAuth('crudDataMaster', {
        modul: tipe === 'PELANGGAN' ? 'Pelanggan' : 'Supplier', 
        action: 'CREATE', 
        key: tipe === 'PELANGGAN' ? 'ID_Pelanggan' : 'ID_Supplier', 
        id: '', 
        obj: obj
    });

    if(res.status) { 
        document.getElementById('form-wrap-'+pref).classList.add('hidden'); 
        syncDataLiveBackground(); 
        showInlineNotif('success', 'Data tersimpan!'); 
    } else { 
        notif.innerText=res.msg; 
        notif.className="text-xs font-bold p-3 rounded-lg mb-4 bg-red-50 text-red-500 border border-red-100 block"; 
    } 
    btn.innerText = "Simpan Data"; btn.disabled = false; 
}
function lihatRiwayatPelanggan(id) {
    let plg = state.data.pelanggan.find(p => p.ID_Pelanggan === id);
    let nama = plg ? plg.Nama_Pelanggan : id;
    document.getElementById('riwayat-plg-title').innerText = "Riwayat: " + nama;
    let riwayat = state.data.penjualan ? state.data.penjualan.filter(t => t.ID_Pelanggan === id) : [];
    let html = `<table class="w-full text-left text-sm"><tr class="border-b bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider"><th class="p-3">Waktu & Invoice</th><th class="p-3">Total / Metode</th><th class="p-3 text-center">Status</th></tr>`;
    if(riwayat.length === 0) {
        html += `<tr><td colspan="3" class="p-6 text-center text-slate-400 font-bold">Belum ada riwayat transaksi.</td></tr>`;
    } else {
        riwayat.slice().reverse().forEach(r => {
            let stClass = r.Status === 'LUNAS' ? 'text-emerald-600 bg-emerald-50 border-emerald-200' : (r.Status === 'RETUR' ? 'text-red-600 bg-red-50 border-red-200' : 'text-orange-600 bg-orange-50 border-orange-200');
            html += `<tr class="border-b border-slate-100 hover:bg-slate-50 transition">
                <td class="p-3 font-bold text-slate-700">
                    <span class="text-[10px] text-slate-400 font-normal">${String(r.Waktu).substring(0,16)}</span><br>
                    <a href="javascript:void(0)" onclick="lihatDetailInvoice('${r.ID_Invoice}')" class="text-blue-600 hover:underline text-xs" title="Klik lihat struk">${r.ID_Invoice}</a>
                </td>
                <td class="p-3">
                    <p class="font-black text-slate-800">${formatRp(r.Total_Akhir)}</p>
                    <p class="text-[10px] font-bold text-slate-500 uppercase">${r.Metode_Pembayaran}</p>
                </td>
                <td class="p-3 text-center"><span class="px-2 py-1 rounded text-[9px] font-black uppercase border ${stClass}">${r.Status}</span></td>
            </tr>`;
        });
    }
    html += `</table>`;
    document.getElementById('riwayat-plg-body').innerHTML = html;
    document.getElementById('modal-riwayat-plg').classList.replace('hidden', 'flex');
}

// ====================================================================
// VIEW & FUNGSI: DATABASE SUPPLIER
// ====================================================================
function viewSupplier() { 
  return `
  <div class="bg-white p-6 rounded-2xl shadow-sm border border-slate-100 flex flex-col h-full relative">
    <div class="flex justify-between items-center mb-6">
      <h3 class="font-black text-lg text-slate-800">Database Supplier</h3>
      <div class="flex items-center gap-2">
          <button onclick="exportDataCSV('supplier')" class="bg-emerald-50 text-emerald-600 hover:bg-emerald-500 hover:text-white font-bold p-2.5 rounded-xl shadow-sm transition" title="Export Excel"><i class="fa-solid fa-file-excel"></i></button>
          <button onclick="bukaFormRelasi('SUPPLIER')" class="bg-yellow-500 hover:bg-yellow-600 text-white font-bold px-5 py-2.5 rounded-xl shadow-md transition text-sm flex items-center"><i class="fa-solid fa-plus mr-2"></i>Supplier Baru</button>
      </div>
    </div>
    <div id="form-wrap-sup" class="hidden bg-slate-50 p-5 rounded-2xl border border-yellow-100 mb-6 relative shadow-sm">
      <h4 class="font-black text-yellow-700 mb-4 pb-2 border-b border-yellow-200">Tambah Supplier</h4>
      <div id="sup-inline-notif" class="hidden text-xs font-bold p-3 rounded-lg mb-4 border block"></div>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mb-5">
        <div><label class="text-[10px] font-bold text-slate-500 uppercase">Nama Perusahaan/Supplier</label><input type="text" id="sup-nm" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold bg-white outline-none focus:border-yellow-500"></div>
        <div><label class="text-[10px] font-bold text-slate-500 uppercase">Kontak PIC / Sales</label><input type="text" id="sup-hp" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold bg-white outline-none focus:border-yellow-500"></div>
        <div class="md:col-span-2"><label class="text-[10px] font-bold text-slate-500 uppercase">Alamat Lengkap</label><input type="text" id="sup-al" class="w-full border border-slate-200 p-2.5 rounded-lg font-bold bg-white outline-none focus:border-yellow-500"></div>
      </div>
      <div class="flex gap-2">
        <button onclick="simpanRelasi('SUPPLIER')" id="btn-submit-sup" class="bg-yellow-500 text-white font-bold px-6 py-2.5 rounded-lg text-sm shadow hover:bg-yellow-600 transition">Simpan</button>
        <button onclick="document.getElementById('form-wrap-sup').classList.add('hidden')" class="bg-slate-200 text-slate-600 font-bold px-6 py-2.5 rounded-lg text-sm hover:bg-slate-300 transition">Batal</button>
      </div>
    </div>
    <div class="flex-1 overflow-auto rounded-xl border border-slate-200 bg-white">
      <table class="w-full text-left min-w-[800px]">
        <thead class="bg-slate-100 text-[10px] text-slate-500 font-black uppercase tracking-wider sticky top-0 z-10 shadow-sm">
          <tr><th class="p-4 pl-6">ID & Nama Pemasok</th><th class="p-4">Kontak & Alamat</th><th class="p-4">Hutang Aktif</th><th class="p-4 pr-6 text-center">Aksi</th></tr>
        </thead>
        <tbody id="tabel-supplier-ui" class="divide-y divide-slate-100 text-sm font-bold text-slate-700"></tbody>
      </table>
    </div>
  </div>
  <div id="modal-riwayat-sup" class="fixed inset-0 bg-black/60 z-[105] hidden items-center justify-center p-5">
     <div class="bg-white p-6 rounded-2xl w-full max-w-2xl shadow-2xl flex flex-col max-h-[85vh]">
       <div class="flex justify-between items-center mb-4 border-b pb-2">
         <h3 class="font-black text-lg text-yellow-600" id="riwayat-sup-title">Performa Supplier</h3>
         <button onclick="document.getElementById('modal-riwayat-sup').classList.replace('flex','hidden')" class="text-red-500 hover:text-red-700"><i class="fa-solid fa-xmark text-xl"></i></button>
       </div>
       <div class="grid grid-cols-3 gap-3 mb-4">
          <div class="bg-blue-50 border border-blue-100 p-3 rounded-xl text-center"><p class="text-[10px] font-bold text-blue-600 uppercase">Total PO / Order</p><p class="text-lg md:text-2xl font-black text-blue-800" id="rs-tot-po">0</p></div>
          <div class="bg-emerald-50 border border-emerald-100 p-3 rounded-xl text-center"><p class="text-[10px] font-bold text-emerald-600 uppercase">Total Nilai Pembelian</p><p class="text-lg md:text-xl font-black text-emerald-800 truncate" id="rs-tot-nilai">Rp 0</p></div>
          <div class="bg-red-50 border border-red-100 p-3 rounded-xl text-center shadow-inner"><p class="text-[10px] font-bold text-red-600 uppercase">Hutang (Belum Lunas)</p><p class="text-lg md:text-xl font-black text-red-800 truncate" id="rs-tot-hutang">Rp 0</p></div>
       </div>
       <p class="text-xs font-bold text-slate-400 uppercase mb-2">Riwayat Purchase Order (PO)</p>
       <div class="flex-1 overflow-y-auto border border-slate-200 rounded-xl">
           <table class="w-full text-left text-sm">
               <thead class="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider sticky top-0 shadow-sm">
                   <tr><th class="p-3 pl-4">Tanggal & No. PO</th><th class="p-3">Total Tagihan</th><th class="p-3 text-center">Status Pembayaran</th></tr>
               </thead>
               <tbody id="riwayat-sup-body" class="divide-y divide-slate-100"></tbody>
           </table>
       </div>
     </div>
  </div>
  `; 
}
function filterSupplierUI() { 
    let html = ""; 
    if(state.data.supplier) { 
        state.data.supplier.forEach(p => { 
            let riwayat = state.data.pembelian ? state.data.pembelian.filter(t => t.ID_Supplier === p.ID_Supplier) : [];
            let totalHutangReal = 0;
            riwayat.forEach(r => { if(r.Status_Bayar === 'HUTANG') totalHutangReal += parseFloat(r.Total_Tagihan || 0); });
            let hutangClass = totalHutangReal > 0 ? 'text-red-500 bg-red-50 border-red-200' : 'text-slate-400 bg-slate-50 border-slate-200';
            html += `<tr class="hover:bg-slate-50 transition">
                <td class="p-4 pl-6"><p class="font-bold text-slate-800">${p.Nama_Supplier}</p><p class="text-[10px] text-yellow-600 font-mono mt-1">${p.ID_Supplier}</p></td>
                <td class="p-4 text-sm text-slate-600"><i class="fa-solid fa-phone text-slate-400 text-[10px] mr-1"></i> ${p.Kontak||'-'}<br><span class="text-[10px] text-slate-400"><i class="fa-solid fa-building mr-1"></i> ${p.Alamat||'-'}</span></td>
                <td class="p-4"><span class="px-2 py-1 rounded text-xs font-black border ${hutangClass}">${formatRp(totalHutangReal)}</span></td>
                <td class="p-4 pr-6 text-center"><button onclick="lihatRiwayatSupplier('${p.ID_Supplier}')" class="bg-yellow-50 text-yellow-600 px-3 py-1.5 rounded-lg text-xs font-bold hover:bg-yellow-500 hover:text-white transition shadow-sm border border-yellow-100"><i class="fa-solid fa-chart-simple mr-1"></i> Cek Performa</button></td>
            </tr>`; 
        }); 
    } 
    let el = document.getElementById('tabel-supplier-ui'); 
    if(el) el.innerHTML = html || `<tr><td colspan="4" class="p-10 text-center text-slate-400 font-bold">Data Supplier Kosong</td></tr>`; 
}
function lihatRiwayatSupplier(id) {
    let sup = state.data.supplier.find(s => s.ID_Supplier === id);
    let nama = sup ? sup.Nama_Supplier : id;
    document.getElementById('riwayat-sup-title').innerHTML = `<i class="fa-solid fa-truck-fast mr-2"></i> ` + nama;
    let riwayat = state.data.pembelian ? state.data.pembelian.filter(t => t.ID_Supplier === id) : [];
    let totalPO = riwayat.length;
    let totalNilai = 0;
    let totalHutang = 0;
    let html = "";
    if(riwayat.length === 0) {
        html += `<tr><td colspan="3" class="p-6 text-center text-slate-400 font-bold">Belum ada riwayat Purchase Order (PO).</td></tr>`;
    } else {
        riwayat.slice().reverse().forEach(r => {
            let nominal = parseFloat(r.Total_Tagihan || 0);
            totalNilai += nominal;
            if(r.Status_Bayar === 'HUTANG') totalHutang += nominal;
            let stClass = r.Status_Bayar === 'LUNAS' ? 'text-emerald-600 bg-emerald-50 border-emerald-200' : 'text-red-600 bg-red-50 border-red-200';
            html += `<tr class="hover:bg-slate-50 transition">
                <td class="p-3 pl-4 font-bold text-slate-700">
                    <span class="text-[10px] text-slate-400 font-normal">${String(r.Waktu).substring(0,16)}</span><br>
                    <a href="javascript:void(0)" onclick="lihatDetailPO('${escapeJsStr(r.ID_PO)}')" class="text-blue-600 hover:underline text-xs" title="Klik lihat detail PO">${escapeHtml(r.ID_PO)}</a>
                </td>
                <td class="p-3 font-black text-slate-800">${formatRp(nominal)}</td>
                <td class="p-3 text-center"><span class="px-2 py-1 rounded text-[9px] font-black uppercase border ${stClass}">${r.Status_Bayar}</span></td>
            </tr>`;
        });
    }
    document.getElementById('rs-tot-po').innerText = totalPO;
    document.getElementById('rs-tot-nilai').innerText = formatRp(totalNilai);
    document.getElementById('rs-tot-hutang').innerText = formatRp(totalHutang);
    document.getElementById('riwayat-sup-body').innerHTML = html;
    document.getElementById('modal-riwayat-sup').classList.replace('hidden', 'flex');
}

// ====================================================================
// VIEW & FUNGSI: PEMBELIAN (PURCHASE ORDER) & HUTANG
// ====================================================================
function viewPembelian() { 
  let optSup = `<option value="">-- Pilih Supplier --</option>`; 
  if(state.data.supplier) { state.data.supplier.forEach(s => { optSup += `<option value="${s.ID_Supplier}">${s.Nama_Supplier}</option>`; }); } 
  return `
  <div class="bg-white p-6 rounded-2xl shadow-sm border border-slate-100 flex flex-col h-full relative">
    <div class="flex justify-between items-center mb-6">
       <h3 class="font-black text-lg text-slate-800">Manajemen Pembelian (PO)</h3>
       <button onclick="exportDataCSV('pembelian')" class="bg-emerald-50 text-emerald-600 hover:bg-emerald-500 hover:text-white font-bold px-4 py-2 rounded-xl shadow-sm transition text-xs flex items-center"><i class="fa-solid fa-file-excel mr-2"></i> Export PO</button>
    </div>
    <div class="flex gap-4 border-b-2 border-slate-200 mb-6 font-bold text-sm overflow-x-auto">
        <div class="tab-custom active" id="tab-po-buat" onclick="gantiTabPO('buat')">Buat PO Baru</div>
        <div class="tab-custom" id="tab-po-riwayat" onclick="gantiTabPO('riwayat')">Riwayat & Hutang PO</div>
    </div>
    <div id="konten-po-buat" class="flex-1 flex flex-col min-h-0">
        <div id="po-inline-notif" class="hidden text-xs font-bold p-3 rounded-lg mb-4 border block"></div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-6 flex-1 min-h-0">
            <div class="flex flex-col gap-4">
                <div class="bg-slate-50 p-4 rounded-xl border border-slate-200">
                    <label class="text-xs font-bold text-slate-500 uppercase">Pilih Supplier</label>
                    <select id="po-sup" class="w-full border border-slate-200 p-3 rounded-xl mt-1 font-bold outline-none focus:border-blue-500">${optSup}</select>
                </div>
                <div class="bg-slate-50 p-4 rounded-xl border border-slate-200 flex-1 overflow-auto flex flex-col">
                    <label class="text-xs font-bold text-slate-500 uppercase mb-2">Tambahkan Produk ke PO</label>
                    <div class="flex gap-2 mb-4">
                        <select id="po-prd-select" class="flex-1 border border-slate-200 p-2 rounded-lg text-sm font-bold outline-none focus:border-blue-500">
                            <option value="">-- Pilih Produk --</option>
                            ${state.data.produk ? state.data.produk.map(p => `<option value="${escapeHtml(p.ID_Produk)}">${escapeHtml(p.Nama_Produk)}${p.Barcode && p.Barcode !== '-' ? ' [' + escapeHtml(p.Barcode) + ']' : ''}${p.Warna && p.Warna !== '-' ? ' (' + escapeHtml(p.Warna) + ')' : ''} - Modal: ${formatRp(p.Harga_Beli)} (${escapeHtml(p.Cabang || 'Pusat')})</option>`).join('') : ''}
                        </select>
                        <input type="number" id="po-prd-qty" placeholder="Qty" class="w-20 border border-slate-200 p-2 rounded-lg text-sm font-bold text-center outline-none focus:border-blue-500">
                        <button onclick="tambahItemPO()" class="bg-blue-600 hover:bg-blue-700 transition text-white px-3 rounded-lg"><i class="fa-solid fa-plus"></i></button>
                    </div>
                    <div id="po-cart-ui" class="flex-1 bg-white border border-slate-200 rounded-lg p-2 overflow-y-auto space-y-2"></div>
                </div>
            </div>
            <div class="bg-slate-900 text-white p-6 rounded-2xl shadow-inner flex flex-col">
                <h4 class="text-slate-400 font-bold mb-4 border-b border-white/10 pb-2">Ringkasan Pembelian</h4>
                <div class="flex justify-between mb-2"><span class="text-sm">Total Item:</span><span id="po-sum-item" class="font-black">0</span></div>
                <div class="flex justify-between mb-6"><span class="text-sm">Estimasi Subtotal:</span><span id="po-sum-rp" class="font-black text-emerald-400 text-xl">Rp 0</span></div>
                <label class="text-xs font-bold text-slate-400 uppercase">Status Pembayaran</label>
                <select id="po-status" class="w-full bg-slate-800 border border-slate-700 text-white p-3 rounded-xl mt-1 mb-6 font-bold outline-none">
                    <option value="LUNAS">Bayar LUNAS (Potong Kas)</option>
                    <option value="HUTANG">HUTANG (Bayar Nanti)</option>
                </select>
                <div class="mt-auto">
                    <button onclick="bukaModalConfirm('Simpan PO', 'Yakin memproses Pembelian ini?', 'po', simpanDataPO)" class="w-full bg-emerald-500 hover:bg-emerald-600 text-white font-black py-4 rounded-xl shadow-lg transition text-base">SIMPAN & TERIMA BARANG</button>
                </div>
            </div>
        </div>
    </div>
    <div id="konten-po-riwayat" class="hidden flex-1 flex flex-col">
        <div class="bg-orange-50 border border-orange-200 text-orange-800 p-4 rounded-xl mb-4 text-xs font-bold">
            <i class="fa-solid fa-circle-info mr-1"></i> Data tagihan HUTANG akan otomatis memotong Kas Keuangan saat ditekan tombol <b>Bayar Lunas</b>.
        </div>
        <div class="flex-1 overflow-auto rounded-xl border border-slate-200 bg-white">
            <table class="w-full text-left min-w-[900px]">
                <thead class="bg-slate-100 text-[10px] text-slate-500 font-black uppercase tracking-wider sticky top-0 shadow-sm z-10">
                    <tr><th class="p-4 pl-6">No. PO & Waktu</th><th class="p-4">Supplier</th><th class="p-4">Total Tagihan</th><th class="p-4">Status</th><th class="p-4 pr-6 text-center">Aksi Manajemen</th></tr>
                </thead>
                <tbody id="tabel-riwayat-po-body" class="divide-y divide-slate-100 text-sm font-bold text-slate-700"></tbody>
            </table>
        </div>
    </div>
  </div>
  `; 
}
function gantiTabPO(tab) { 
    document.getElementById('konten-po-buat').classList.add('hidden'); 
    document.getElementById('konten-po-riwayat').classList.add('hidden'); 
    document.getElementById('tab-po-buat').className = "tab-custom"; 
    document.getElementById('tab-po-riwayat').className = "tab-custom"; 
    document.getElementById(`konten-po-${tab}`).classList.remove('hidden'); 
    document.getElementById(`tab-po-${tab}`).className = "tab-custom active"; 
    if(tab === 'riwayat') renderRiwayatPO(); 
}
function renderRiwayatPO() {
    let html = ""; 
    if(!state.data.pembelian || state.data.pembelian.length === 0) { 
        html = `<tr><td colspan="5" class="p-8 text-center text-slate-400 font-bold">Belum ada riwayat pembelian (PO).</td></tr>`; 
    } else { 
        state.data.pembelian.slice().reverse().forEach(t => { 
            let sup = state.data.supplier.find(s => s.ID_Supplier === t.ID_Supplier);
            let namaSup = sup ? sup.Nama_Supplier : t.ID_Supplier;
            let stClass = t.Status_Bayar === 'LUNAS' ? 'bg-emerald-100 text-emerald-600 border-emerald-200' : (t.Status_Bayar === 'RETUR' ? 'bg-slate-100 text-slate-500 border-slate-200' : 'bg-red-100 text-red-600 border-red-200'); 
            let actionBtns = `<button onclick="lihatDetailPO('${t.ID_PO}')" class="bg-blue-50 text-blue-600 px-3 py-1.5 rounded-lg text-xs font-bold hover:bg-blue-600 hover:text-white transition shadow-sm border border-blue-100 mr-2" title="Lihat Detail Barang"><i class="fa-solid fa-eye"></i> Detail</button>`;
            if(t.Status_Bayar === 'HUTANG') {
                actionBtns += `<button onclick="bukaModalConfirm('Bayar Hutang', 'Lunasi hutang PO ini? (Saldo Kas Anda akan terpotong).', 'po', function(){ eksekusiBayarHutangPO('${t.ID_PO}') })" class="bg-red-50 text-red-600 px-3 py-1.5 rounded-lg text-xs font-bold hover:bg-red-600 hover:text-white transition shadow-sm border border-red-100 mr-2" title="Bayar Lunas"><i class="fa-solid fa-money-bill-wave"></i> Bayar Lunas</button>`;
            }
            if(t.Status_Bayar !== 'RETUR') {
                 actionBtns += `<button onclick="bukaModalConfirm('Retur Pembelian', 'Yakin meretur PO ini ke Supplier? Stok akan otomatis ditarik (dikurangi).', 'retur', function(){ eksekusiReturPO('${t.ID_PO}') })" class="bg-orange-50 text-orange-600 px-3 py-1.5 rounded-lg text-xs font-bold hover:bg-orange-600 hover:text-white transition shadow-sm border border-orange-100" title="Retur PO"><i class="fa-solid fa-rotate-left"></i> Retur</button>`;
            }
            html += `<tr class="hover:bg-slate-50 transition">
                <td class="p-4 pl-6"><p onclick="lihatDetailPO('${t.ID_PO}')" class="text-sm text-blue-600 font-black cursor-pointer hover:underline">#${t.ID_PO}</p><p class="text-[10px] text-slate-400 font-bold mt-1">${String(t.Waktu).substring(0,16)}</p></td>
                <td class="p-4"><p class="text-sm font-bold text-slate-800">${namaSup}</p><p class="text-[10px] text-slate-400">Oleh: ${t.Admin}</p></td>
                <td class="p-4 font-black text-slate-800">${formatRp(t.Total_Tagihan)}</td>
                <td class="p-4"><span class="px-2 py-1 rounded text-[10px] font-black uppercase border ${stClass}">${t.Status_Bayar}</span></td>
                <td class="p-4 pr-6 flex justify-center items-center h-full mt-2">${actionBtns}</td>
            </tr>`; 
        }); 
    } 
    document.getElementById('tabel-riwayat-po-body').innerHTML = html;
}
function lihatDetailPO(inv) { 
    let trx = state.data.pembelian.find(t => t.ID_PO === inv);
    let det = state.data.pembelian_detail ? state.data.pembelian_detail.filter(d => d.ID_PO === inv) : []; 
    let sup = state.data.supplier.find(s => s.ID_Supplier === (trx ? trx.ID_Supplier : ''));
    let html = `<div class="mb-4 text-xs flex justify-between bg-slate-50 p-3 rounded-lg border border-slate-200">
        <div><p class="text-slate-500 font-bold">Supplier:</p><p class="font-black text-blue-600">${sup ? sup.Nama_Supplier : '-'}</p></div>
        <div class="text-right"><p class="text-slate-500 font-bold">Status:</p><p class="font-black uppercase">${trx ? trx.Status_Bayar : '-'}</p></div>
    </div>`;
    html += `<table class="w-full text-left text-sm mb-4"><tr class="border-b text-slate-500 text-xs uppercase"><th class="py-2">Item Produk</th><th class="text-center">Qty Masuk</th><th class="text-right">Harga Modal</th></tr>`; 
    if(det.length === 0) { 
        html += `<tr><td colspan="3" class="py-4 text-center text-slate-400 font-bold">Detail tidak ditemukan.</td></tr>`; 
    } else { 
        det.forEach(d => { 
            let prd = state.data.produk.find(p => p.ID_Produk === d.ID_Produk); 
            let nm = prd ? prd.Nama_Produk : d.ID_Produk; 
            html += `<tr class="border-b"><td class="py-2 font-bold text-slate-700">${nm}</td><td class="font-black text-center text-emerald-600">+${d.Qty}</td><td class="text-right font-bold text-slate-600">${formatRp(d.Total_Harga)}</td></tr>`; 
        }); 
    } 
    html += `</table>`; 
    if(trx) {
        html += `<div class="flex justify-between items-center bg-slate-900 text-white p-3 rounded-lg">
            <span class="text-xs font-bold uppercase tracking-wider">Total Tagihan</span>
            <span class="font-black text-emerald-400 text-xl">${formatRp(trx.Total_Tagihan)}</span>
        </div>`;
    }
    document.getElementById('detail-inv-title').innerText = "DETAIL BARANG PO #" + inv; 
    document.getElementById('detail-inv-body').innerHTML = html; 
    document.getElementById('modal-detail-inv').classList.replace('hidden','flex'); 
}
async function eksekusiBayarHutangPO(id) {
    showInlineNotif('info', 'Memproses pelunasan...');
    let res = await requestAPIWithAuth('bayarHutangPO', { id_po: id, admin: state.user });
    if(res.status) { showInlineNotif('success', res.msg); syncDataLiveBackground(); setTimeout(renderRiwayatPO, 1500); } 
    else { showInlineNotif('error', res.msg); }
}
async function eksekusiReturPO(id) {
    showInlineNotif('info', 'Memproses retur PO...');
    let res = await requestAPIWithAuth('prosesReturPembelian', { id_po: id, admin: state.user });
    if(res.status) { showInlineNotif('success', res.msg); syncDataLiveBackground(); setTimeout(renderRiwayatPO, 1500); } 
    else { showInlineNotif('error', res.msg); }
}
function tambahItemPO() {      let id = document.getElementById('po-prd-select').value;      let qty = parseFloat(document.getElementById('po-prd-qty').value);      if(!id || !qty || qty <= 0) return showInlineNotif('error', 'Pilih produk dan isi Qty!');      let prd = state.data.produk.find(p => p.ID_Produk === id);      if(prd) {          let hb = parseFloat(prd.Harga_Beli||0);          let idxAda = state.keranjangPO.findIndex(x => String(x.id_produk) === String(prd.ID_Produk));         if(idxAda > -1) {             state.keranjangPO[idxAda].qty += qty;             state.keranjangPO[idxAda].total = state.keranjangPO[idxAda].qty * state.keranjangPO[idxAda].harga_beli;         } else {             state.keranjangPO.push({ id_produk: prd.ID_Produk, nama: prd.Nama_Produk, qty: qty, harga_beli: hb, total: hb * qty });          }         document.getElementById('po-prd-qty').value = "";          renderKeranjangPO();      }  }
function hapusItemPO(idx) { state.keranjangPO.splice(idx, 1); renderKeranjangPO(); }
function renderKeranjangPO() { let html = "", sum = 0, jml = 0; if(state.keranjangPO.length === 0) { html = `<div class="text-center py-5 text-slate-300"><p class="text-xs font-bold">Belum ada item ditambahkan</p></div>`; } else { state.keranjangPO.forEach((k,i) => { sum+=k.total; jml+=k.qty; html += `<div class="p-2 border border-slate-100 rounded bg-slate-50 flex justify-between items-center"><div class="flex-1"><p class="text-xs font-bold text-slate-700">${k.nama}</p><p class="text-[10px] text-slate-400">${k.qty} x ${formatRp(k.harga_beli)}</p></div><div class="flex items-center gap-2"><p class="text-xs font-black text-blue-600">${formatRp(k.total)}</p><button onclick="hapusItemPO(${i})" class="text-red-500 px-2 hover:bg-red-100 rounded transition"><i class="fa-solid fa-xmark"></i></button></div></div>`; }); } let el = document.getElementById('po-cart-ui'); if(el) el.innerHTML = html; if(document.getElementById('po-sum-item')) { document.getElementById('po-sum-item').innerText = jml; document.getElementById('po-sum-rp').innerText = formatRp(sum); } }
let isSavingPO = false;
async function simpanDataPO() { 
    if (isSavingPO) return;
    let sup = document.getElementById('po-sup').value; let stat = document.getElementById('po-status').value; 
    if(!sup) return showInlineNotif('error', 'Supplier wajib dipilih!'); if(state.keranjangPO.length === 0) return showInlineNotif('error', 'List PO kosong!'); 
    isSavingPO = true;
    try {
        let totalNominal = state.keranjangPO.reduce((sum, item) => sum + item.total, 0); 
        let payload = { id_supplier: sup, subtotal: totalNominal, total_tagihan: totalNominal, status_bayar: stat, admin: state.user, items: state.keranjangPO, cabang: state.cabang }; 
        showInlineNotif('info', 'Memproses Pembelian...'); 
        let res = await requestAPIWithAuth('prosesPembelianPO', payload);
        if(res && res.status) { showInlineNotif('success', res.msg); state.keranjangPO = []; renderKeranjangPO(); document.getElementById('po-sup').value = ""; syncDataLiveBackground(); } else showInlineNotif('error', res ? res.msg : 'Gagal menyimpan PO'); 
    } finally {
        isSavingPO = false;
    }
}

// ====================================================================
// VIEW & FUNGSI: LAPORAN BISNIS & ANALISIS FINANSIAL
// ====================================================================
function viewLaporan() { 
  let savedCabang = JSON.parse(localStorage.getItem('sanstech_list-gudang') || '["Pusat"]'); 
  if(!savedCabang.includes("Pusat")) savedCabang.unshift("Pusat");
  let filterCabangHtml = '';
  let roleNorm = String(state.role).toUpperCase().replace(/\s+/g, '');
  
  if(roleNorm === 'SUPERADMIN') {
      filterCabangHtml = `<div><label class="text-[10px] font-bold text-slate-500 uppercase">Pilih Cabang</label><br><select id="lap-filter-cabang" onchange="renderChartLaporan()" class="border border-slate-300 p-2.5 rounded-lg mt-1 font-bold outline-none bg-white focus:border-blue-500 min-w-[150px]"><option value="SEMUA">Semua Cabang</option>`;
      savedCabang.forEach(c => { filterCabangHtml += `<option value="${c}">${c}</option>`; });
      filterCabangHtml += `</select></div>`;
  } else {
      filterCabangHtml = `<div><label class="text-[10px] font-bold text-slate-500 uppercase">Pilih Cabang</label><br><input type="text" id="lap-filter-cabang" value="${state.cabang}" class="border border-slate-300 p-2.5 rounded-lg mt-1 font-bold bg-slate-100 cursor-not-allowed min-w-[150px] uppercase text-center" readonly></div>`;
  }

  return ` 
  <div class="bg-white p-6 rounded-2xl shadow-sm border border-slate-100 flex flex-col h-full overflow-y-auto"> 
      <div class="flex flex-col md:flex-row justify-between md:items-center mb-6 gap-4 border-b border-slate-200 pb-4">
          <h3 class="font-black text-xl text-slate-800"><i class="fa-solid fa-chart-pie text-blue-600 mr-2"></i> Pusat Analisis & Laporan Bisnis</h3>
      </div>
      <div class="bg-slate-50 p-5 rounded-2xl border border-slate-200 mb-6 shadow-sm">
          <div class="flex flex-wrap gap-4 items-end mb-4">
              ${filterCabangHtml}
              <div><label class="text-[10px] font-bold text-slate-500 uppercase">Dari Tanggal</label><br><input type="date" id="lap-start" onchange="renderChartLaporan()" class="border border-slate-300 p-2.5 rounded-lg mt-1 font-bold outline-none bg-white focus:border-blue-500 min-w-[160px]"></div>
              <div><label class="text-[10px] font-bold text-slate-500 uppercase">Sampai Tanggal</label><br><input type="date" id="lap-end" onchange="renderChartLaporan()" class="border border-slate-300 p-2.5 rounded-lg mt-1 font-bold outline-none bg-white focus:border-blue-500 min-w-[160px]"></div>
              <button onclick="renderChartLaporan()" class="bg-blue-600 hover:bg-blue-700 transition text-white px-6 py-2.5 rounded-lg font-black shadow-md"><i class="fa-solid fa-filter mr-2"></i> Terapkan Filter</button>
          </div>
      </div>
      <div class="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6"> 
        <div class="bg-white border-l-4 border-blue-500 p-5 rounded-xl shadow-sm"><p class="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Total Omset (Range)</p><p class="text-xl md:text-2xl font-black text-slate-800 truncate" id="lap-omset">Rp 0</p></div> 
        <div class="bg-white border-l-4 border-emerald-500 p-5 rounded-xl shadow-sm"><p class="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Laba Kotor (Range)</p><p class="text-xl md:text-2xl font-black text-emerald-600 truncate" id="lap-laba-kotor">Rp 0</p></div> 
        <div class="bg-white border-l-4 border-purple-500 p-5 rounded-xl shadow-sm"><p class="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Laba Bersih (Range)</p><p class="text-xl md:text-2xl font-black text-purple-600 truncate" id="lap-laba-bersih">Rp 0</p></div> 
        
        <!-- INI SUDAH DIGANTI MENJADI RANGE -->
        <div class="bg-slate-900 border-l-4 border-orange-500 p-5 rounded-xl shadow-md"><p class="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Kas Bersih (Range)</p><p class="text-xl md:text-2xl font-black text-orange-400 truncate" id="lap-kas">Rp 0</p></div> 
      
      </div> 
      <div class="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm mb-6">
          <h4 class="font-black text-slate-800 mb-4 border-b pb-3"><i class="fa-solid fa-tags text-cyan-500 mr-2"></i>Rincian Penjualan per Kategori (Lunas)</h4>
          <div class="grid grid-cols-2 md:grid-cols-4 gap-4" id="lap-kategori"></div>
      </div>
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-6">
          <div class="lg:col-span-1 bg-white p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col">
              <h4 class="font-black text-slate-800 mb-4 border-b pb-3"><i class="fa-solid fa-file-invoice-dollar text-emerald-500 mr-2"></i>Rincian Laba Rugi</h4>
              <div class="flex-1 space-y-3">
                  <div class="flex justify-between text-sm"><span class="text-slate-500 font-bold">Penjualan Kotor</span><span class="font-black text-slate-800" id="dtl-omset">Rp 0</span></div>
                  <div class="flex justify-between text-sm"><span class="text-slate-500 font-bold">Total HPP (Modal)</span><span class="font-black text-red-500" id="dtl-hpp">- Rp 0</span></div>
                  <div class="flex justify-between text-sm border-t border-dashed pt-3"><span class="text-blue-600 font-bold">Laba Kotor</span><span class="font-black text-blue-600" id="dtl-kotor">Rp 0</span></div>
                  <div class="flex justify-between text-sm mt-4"><span class="text-slate-500 font-bold">Pengeluaran Operasional</span><span class="font-black text-red-500" id="dtl-op">- Rp 0</span></div>
                  <div class="flex justify-between text-sm bg-purple-50 p-3 rounded-lg mt-3 border border-purple-100 shadow-inner"><span class="text-purple-700 font-black uppercase text-xs flex items-center">Laba Bersih</span><span class="font-black text-purple-700 text-lg" id="dtl-bersih">Rp 0</span></div>
              </div>
          </div>
          <div class="lg:col-span-2 bg-white p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col">
              <h4 class="font-black text-slate-800 mb-4"><i class="fa-solid fa-chart-column text-blue-500 mr-2"></i>Grafik Penjualan & Modal</h4>
              <div class="relative w-full flex-1 min-h-[200px]"><canvas id="chartLaporanLaba"></canvas></div>
          </div>
      </div>
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-6">
        <div class="lg:col-span-2 bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
            <h4 class="font-black text-slate-800 mb-4 border-b pb-3"><i class="fa-solid fa-building text-blue-500 mr-2"></i>Rekap Inventaris & SO Cabang</h4>
            <div class="overflow-x-auto">
                <table class="w-full text-left min-w-[600px]">
                    <thead class="bg-slate-50 text-[10px] text-slate-500 font-black uppercase tracking-wider">
                        <tr><th class="p-3 rounded-tl-lg">Nama Cabang</th><th class="p-3 text-center text-blue-600">Sisa Unit Aktual</th><th class="p-3 text-center text-emerald-600">Unit Terjual (Lunas)</th><th class="p-3 text-center text-orange-600 rounded-tr-lg">Pending SO (Gantung)</th></tr>
                    </thead>
                    <tbody id="lap-rekap-cabang" class="divide-y divide-slate-100 text-sm font-bold text-slate-700">
                        <tr><td colspan="4" class="text-center p-4">Loading...</td></tr>
                    </tbody>
                </table>
            </div>
        </div>
        <div class="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col">
            <h4 class="font-black text-slate-800 mb-4 border-b pb-3"><i class="fa-solid fa-medal text-orange-500 mr-2"></i>Top 5 Terlaris (Range)</h4>
            <div class="flex-1 overflow-y-auto space-y-2 pr-2" id="lap-terlaris"></div>
        </div>
      </div> 
      <div class="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm mb-10">
          <h4 class="font-black text-slate-800 mb-4"><i class="fa-solid fa-download text-emerald-500 mr-2"></i>Export Data Laporan (Download CSV)</h4> 
          <div class="grid grid-cols-2 md:grid-cols-4 gap-4"> 
             <button onclick="exportDataCSV('penjualan')" class="bg-slate-50 text-slate-700 font-bold p-3 rounded-xl border border-slate-200 hover:bg-emerald-50 hover:text-emerald-700 hover:border-emerald-200 transition flex items-center justify-center gap-2"><i class="fa-solid fa-file-excel text-emerald-600"></i> Detail Penjualan</button> 
             <button onclick="exportDataCSV('pembelian')" class="bg-slate-50 text-slate-700 font-bold p-3 rounded-xl border border-slate-200 hover:bg-emerald-50 hover:text-emerald-700 hover:border-emerald-200 transition flex items-center justify-center gap-2"><i class="fa-solid fa-file-excel"></i> Pembelian PO</button> 
             <button onclick="exportDataCSV('stok')" class="bg-slate-50 text-slate-700 font-bold p-3 rounded-xl border border-slate-200 hover:bg-emerald-50 hover:text-emerald-700 hover:border-emerald-200 transition flex items-center justify-center gap-2"><i class="fa-solid fa-file-excel"></i> Kartu Stok</button> 
             <button onclick="exportDataCSV('keuangan')" class="bg-slate-50 text-slate-700 font-bold p-3 rounded-xl border border-slate-200 hover:bg-emerald-50 hover:text-emerald-700 hover:border-emerald-200 transition flex items-center justify-center gap-2"><i class="fa-solid fa-file-excel"></i> Arus Kas</button> 
          </div> 
      </div> 
  </div> `; 
}

function renderChartLaporan() { 
  let startDateVal = document.getElementById('lap-start').value; let endDateVal = document.getElementById('lap-end').value; 
  let filterCabEl = document.getElementById('lap-filter-cabang');
  let filterCab = filterCabEl ? filterCabEl.value.toUpperCase().trim() : 'SEMUA';

  let formatYMD = (dateObj) => { let y = dateObj.getFullYear(); let m = String(dateObj.getMonth() + 1).padStart(2, '0'); let d = String(dateObj.getDate()).padStart(2, '0'); return `${y}-${m}-${d}`; }; 
  let endD = new Date(); if (endDateVal) { let parts = endDateVal.split('-'); endD = new Date(parts[0], parts[1]-1, parts[2], 23, 59, 59); } else { endD.setHours(23, 59, 59, 999); } 
  let startD = new Date(); if (startDateVal) { let parts = startDateVal.split('-'); startD = new Date(parts[0], parts[1]-1, parts[2], 0, 0, 0); } else { startD.setDate(1); startD.setHours(0, 0, 0, 0); } 
  if(document.getElementById('lap-start')) document.getElementById('lap-start').value = formatYMD(startD); if(document.getElementById('lap-end')) document.getElementById('lap-end').value = formatYMD(endD); 
  
  let omsetRange = 0; let hppRange = 0; let pengeluaranRange = 0;
  let terlarisMap = {}; let chartMap = {}; 
  let kategoriMap = {};
  
  if(state.data.penjualan) { 
      let validInvLunas = state.data.penjualan.filter(j => { 
          let wkt = parseTanggalLokal(j.Waktu); 
          let jCab = String(j.Cabang || 'Pusat').toUpperCase().trim();
          let passCab = (filterCab === 'SEMUA' || jCab === filterCab);
          return wkt >= startD && wkt <= endD && j.Status === 'LUNAS' && passCab; 
      });
      let validIds = validInvLunas.map(j => j.ID_Invoice);
      validInvLunas.forEach(j => {
          let total = parseFloat(j.Total_Akhir || 0);
          omsetRange += total;
          let dW = parseTanggalLokal(j.Waktu);
          let tgl = formatYMD(dW);
          if(!chartMap[tgl]) chartMap[tgl] = {omset:0, hpp:0};
          chartMap[tgl].omset += total;
      });
      if(state.data.penjualan_detail) {
          state.data.penjualan_detail.forEach(d => {
              if(validIds.includes(d.ID_Invoice)) {
                  let prd = state.data.produk.find(p => p.ID_Produk === d.ID_Produk);
                  let hppItem = prd ? parseFloat(prd.Harga_Beli || 0) : 0;
                  let totalHppItem = hppItem * parseFloat(d.Qty || 0);
                  hppRange += totalHppItem;
                  let inv = validInvLunas.find(v => v.ID_Invoice === d.ID_Invoice);
                  if(inv) {
                      let tgl = formatYMD(parseTanggalLokal(inv.Waktu));
                      if(chartMap[tgl]) chartMap[tgl].hpp += totalHppItem;
                  }
                  let namaKey = prd ? String(prd.Nama_Produk || d.ID_Produk).trim() : String(d.ID_Produk);
                  if(!terlarisMap[namaKey]) terlarisMap[namaKey] = 0; 
                  terlarisMap[namaKey] += parseFloat(d.Qty||0); 
                  let kat = prd ? (prd.Kategori || "Lainnya") : "Lainnya";
                  if(!kategoriMap[kat]) kategoriMap[kat] = { qty: 0, omset: 0 };
                  kategoriMap[kat].qty += parseFloat(d.Qty||0);
                  kategoriMap[kat].omset += parseFloat(d.Total_Harga || 0);
              }
          });
      }
  }
  
  let labels = []; let dataPenjualan = []; let dataModal = []; 
  let sortedDates = Object.keys(chartMap).sort();
  if(sortedDates.length > 60) sortedDates = sortedDates.slice(sortedDates.length - 60); 
  sortedDates.forEach(tgl => {
      let parts = tgl.split('-');
      labels.push(`${parts[2]}/${parts[1]}`);
      dataPenjualan.push(chartMap[tgl].omset);
      dataModal.push(chartMap[tgl].hpp);
  });
  
  let kasMasukTotal = 0; let kasKeluarTotal = 0;
  if(state.data.keuangan) { 
      state.data.keuangan.forEach(k => { 
          // SMART DETECT CABANG JIKA DARI BACKEND KOSONG
          let rawCabang = k.Cabang;
          if(!rawCabang || rawCabang === '-' || rawCabang === '') {
              if(k.ID_Transaksi) {
                  let refPj = state.data.penjualan.find(x => x.ID_Invoice === k.ID_Transaksi);
                  if(refPj) rawCabang = refPj.Cabang;
                  else {
                      let refPo = state.data.pembelian ? state.data.pembelian.find(x => x.ID_PO === k.ID_Transaksi) : null;
                      if(refPo) rawCabang = refPo.Cabang;
                  }
              }
          }

          let kCab = String(rawCabang || 'Pusat').toUpperCase().trim();
          let passCab = (filterCab === 'SEMUA' || kCab === filterCab);
          
          let wkt = parseTanggalLokal(k.Waktu); 
          let passDate = (wkt >= startD && wkt <= endD);

          // HANYA MENGHITUNG KAS BERDASARKAN FILTER TANGGAL DAN CABANG
          if(passCab && passDate) {
              let nom = parseFloat(k.Nominal||0); 
              if(k.Jenis_Arus === 'PEMASUKAN') kasMasukTotal += nom; else kasKeluarTotal += nom; 
              
              if (k.Jenis_Arus === 'PENGELUARAN' && !String(k.Keterangan).includes('PO ') && !String(k.Keterangan).includes('Pembelian') && !String(k.Keterangan).includes('Retur')) {
                  pengeluaranRange += nom;
              }
          }
      }); 
  }
  
  let labaKotorRange = omsetRange - hppRange;
  let labaBersihRange = labaKotorRange - pengeluaranRange;
  
  if(document.getElementById('lap-omset')) document.getElementById('lap-omset').innerText = formatRp(omsetRange); 
  if(document.getElementById('lap-laba-kotor')) document.getElementById('lap-laba-kotor').innerText = formatRp(labaKotorRange); 
  if(document.getElementById('lap-laba-bersih')) document.getElementById('lap-laba-bersih').innerText = formatRp(labaBersihRange); 
  if(document.getElementById('lap-kas')) document.getElementById('lap-kas').innerText = formatRp(kasMasukTotal - kasKeluarTotal); 
  if(document.getElementById('dtl-omset')) document.getElementById('dtl-omset').innerText = formatRp(omsetRange); 
  if(document.getElementById('dtl-hpp')) document.getElementById('dtl-hpp').innerText = "- " + formatRp(hppRange); 
  if(document.getElementById('dtl-kotor')) document.getElementById('dtl-kotor').innerText = formatRp(labaKotorRange); 
  if(document.getElementById('dtl-op')) document.getElementById('dtl-op').innerText = "- " + formatRp(pengeluaranRange); 
  if(document.getElementById('dtl-bersih')) document.getElementById('dtl-bersih').innerText = formatRp(labaBersihRange); 
  
  let htmlKat = "";
  let sortedKat = Object.keys(kategoriMap).sort((a,b) => kategoriMap[b].omset - kategoriMap[a].omset);
  if(sortedKat.length === 0) {
      htmlKat = `<p class="col-span-full text-center text-slate-400 font-bold py-4">Belum ada data penjualan kategori.</p>`;
  } else {
      sortedKat.forEach(k => {
          let d = kategoriMap[k];
          htmlKat += `<div class="bg-cyan-50 border border-cyan-100 p-4 rounded-xl shadow-sm"><p class="text-[10px] font-black text-cyan-800 mb-1 uppercase tracking-widest">${k}</p><div class="flex flex-col gap-1"><p class="text-lg font-black text-cyan-700">${formatRp(d.omset)}</p><p class="text-[10px] text-cyan-600 font-bold"><i class="fa-solid fa-box mr-1"></i> ${d.qty} Terjual</p></div></div>`;
      });
  }
  if(document.getElementById('lap-kategori')) document.getElementById('lap-kategori').innerHTML = htmlKat;
  
  let rekapCabang = {};
  if(state.data.produk) {
      state.data.produk.forEach(p => {
          let cbg = p.Cabang || 'Pusat';
          let pCab = String(cbg).toUpperCase().trim();
          if(filterCab !== 'SEMUA' && pCab !== filterCab) return;
          
          if(!rekapCabang[cbg]) rekapCabang[cbg] = { stok: 0, terjual: 0, so: 0 };
          rekapCabang[cbg].stok += parseFloat(p.Stok_Saat_Ini || 0);
      });
  }
  if(state.data.penjualan && state.data.penjualan_detail) { 
      let validInv = state.data.penjualan.filter(j => { 
          let wkt = parseTanggalLokal(j.Waktu); 
          let jCab = String(j.Cabang || 'Pusat').toUpperCase().trim();
          let passCab = (filterCab === 'SEMUA' || jCab === filterCab);
          return wkt >= startD && wkt <= endD && j.Status !== 'RETUR' && passCab; 
      }); 
      validInv.forEach(j => {
          let cbg = j.Cabang || 'Pusat';
          if(!rekapCabang[cbg]) rekapCabang[cbg] = { stok: 0, terjual: 0, so: 0 };
          let totalUnit = 0;
          state.data.penjualan_detail.forEach(d => { if(d.ID_Invoice === j.ID_Invoice) totalUnit += parseFloat(d.Qty || 0); });
          if(j.Status === 'SO/PESANAN' || j.Status === 'PESANAN') rekapCabang[cbg].so += totalUnit;
          else if (j.Status === 'LUNAS') rekapCabang[cbg].terjual += totalUnit;
      });
  } 
  let htmlRekap = "";
  Object.keys(rekapCabang).forEach(k => {
      let d = rekapCabang[k];
      htmlRekap += `<tr class="hover:bg-slate-50 transition"><td class="p-3 font-black uppercase text-slate-800"><i class="fa-solid fa-store text-slate-400 mr-2"></i>${k}</td><td class="p-3 text-center text-blue-600 font-black text-lg">${d.stok} Unit</td><td class="p-3 text-center text-emerald-600 font-black text-lg">${d.terjual} Unit</td><td class="p-3 text-center text-orange-600 font-black text-lg">${d.so} Unit</td></tr>`;
  });
  if(htmlRekap === "") htmlRekap = `<tr><td colspan="4" class="text-center p-4 text-slate-400">Belum ada data cabang.</td></tr>`;
  if(document.getElementById('lap-rekap-cabang')) document.getElementById('lap-rekap-cabang').innerHTML = htmlRekap;
  
  let sortTerlaris = Object.keys(terlarisMap).map(k => ({nama: k, qty: terlarisMap[k]})).sort((a,b) => b.qty - a.qty).slice(0, 5); let htmlTerlaris = ""; if(sortTerlaris.length === 0) { htmlTerlaris = `<p class="text-xs text-slate-500 text-center mt-8 font-bold">Belum ada data penjualan pada range ini.</p>`; } else { sortTerlaris.forEach((item, idx) => { htmlTerlaris += `<div class="flex justify-between items-center p-3 bg-white border border-slate-100 rounded-xl shadow-sm"><div class="flex items-center gap-3"><div class="w-7 h-7 rounded bg-orange-100 text-orange-600 font-black text-xs flex items-center justify-center">#${idx+1}</div><p class="text-xs font-bold text-slate-700 truncate w-32 md:w-48">${escapeHtml(item.nama)}</p></div><p class="text-xs font-black text-blue-600">${item.qty} Terjual</p></div>`; }); } if(document.getElementById('lap-terlaris')) document.getElementById('lap-terlaris').innerHTML = htmlTerlaris; 
  
  let canvas = document.getElementById('chartLaporanLaba'); if(!canvas) return; if(chartLaporan !== null) chartLaporan.destroy(); let ctx = canvas.getContext('2d'); chartLaporan = new Chart(ctx, { type: 'bar', data: { labels: labels, datasets: [{ label: 'Omset Kotor', data: dataPenjualan, backgroundColor: '#3b82f6', borderRadius: 4 }, { label: 'HPP (Modal)', data: dataModal, backgroundColor: '#f43f5e', borderRadius: 4 }] }, options: { responsive: true, maintainAspectRatio: false } }); 
}
function exportDataCSV(tipe) { 
    try {
        let csv = "\uFEFF"; 
        let fileName = ""; 
        
        // Fungsi amankan karakter aneh / tanda kutip
        const esc = (v) => {
            if (v === null || v === undefined) return '""';
            return '"' + String(v).replace(/"/g, '""') + '"';
        };

        if(tipe === 'penjualan') { 
            if(!state.data.penjualan || state.data.penjualan.length === 0) return showInlineNotif('error', 'Data kosong!'); 
            csv += "Invoice;Waktu;Pelanggan;Kasir;Cabang;Status;Nama Produk;Kategori;Harga Satuan;Qty;Total Harga Item;Metode Bayar\n"; 
            state.data.penjualan.forEach(p => { 
                if(!p) return;
                let dts = state.data.penjualan_detail ? state.data.penjualan_detail.filter(d => d.ID_Invoice === p.ID_Invoice) : [];
                if(dts.length === 0) {
                     csv += `${esc(p.ID_Invoice)};${esc(p.Waktu)};${esc(p.ID_Pelanggan)};${esc(p.Kasir)};${esc(p.Cabang||state.cabang)};${esc(p.Status)};${esc("-")};${esc("-")};${esc(0)};${esc(0)};${esc(p.Total_Akhir)};${esc(p.Metode_Pembayaran)}\n`;
                } else {
                     dts.forEach(d => {
                          let prd = state.data.produk.find(x => x.ID_Produk === d.ID_Produk);
                          let namaPrd = prd ? prd.Nama_Produk : d.ID_Produk; 
                          let katPrd = prd ? prd.Kategori : "Lainnya";
                          csv += `${esc(p.ID_Invoice)};${esc(p.Waktu)};${esc(p.ID_Pelanggan)};${esc(p.Kasir)};${esc(p.Cabang||state.cabang)};${esc(p.Status)};${esc(namaPrd)};${esc(katPrd)};${esc(d.Harga_Satuan||0)};${esc(d.Qty||0)};${esc(d.Total_Harga||0)};${esc(p.Metode_Pembayaran)}\n`;
                     });
                }
            }); 
            fileName = "Data_Penjualan.csv"; 
        } 
        else if(tipe === 'pembelian') { 
            if(!state.data.pembelian || state.data.pembelian.length === 0) return showInlineNotif('error', 'Data kosong!'); 
            csv += "PO;Waktu;Supplier;Total Tagihan;Status Bayar;Admin\n"; 
            state.data.pembelian.forEach(p => { 
                if(!p) return;
                let sup = state.data.supplier.find(s => s.ID_Supplier === p.ID_Supplier);
                let namaSup = sup ? sup.Nama_Supplier : p.ID_Supplier;
                csv += `${esc(p.ID_PO)};${esc(p.Waktu)};${esc(namaSup)};${esc(p.Total_Tagihan)};${esc(p.Status_Bayar)};${esc(p.Admin)}\n`; 
            }); 
            fileName = "Data_Pembelian.csv"; 
        } 
        else if(tipe === 'stok' || tipe === 'stok_mutasi') { 
            if(!state.data.stok || state.data.stok.length === 0) return showInlineNotif('error', 'Data kosong!'); 
            csv += "ID Stok;Waktu;ID Produk;Nama Produk;Pergerakan;Jumlah;Keterangan;Cabang\n"; 
            state.data.stok.forEach(p => { 
                if(!p) return;
                let prd = state.data.produk.find(x => x.ID_Produk === p.ID_Produk);
                let namaPrd = prd ? prd.Nama_Produk : "-"; 
                csv += `${esc(p.ID_Stok)};${esc(p.Waktu)};${esc(p.ID_Produk)};${esc(namaPrd)};${esc(p.Jenis_Pergerakan)};${esc(p.Jumlah)};${esc(p.Keterangan)};${esc(p.Cabang||state.cabang)}\n`; 
            }); 
            fileName = "Data_Mutasi_Stok.csv"; 
        } 
        else if(tipe === 'stok_pantau') { 
            if(!state.data.produk || state.data.produk.length === 0) return showInlineNotif('error', 'Data kosong!'); 
            csv += "ID Produk;Barcode;Nama Produk;Kategori;Cabang;Stok Saat Ini;Satuan\n"; 
            state.data.produk.forEach(p => { 
                if(!p) return;
                csv += `${esc(p.ID_Produk)};${esc(p.Barcode)};${esc(p.Nama_Produk)};${esc(p.Kategori)};${esc(p.Cabang||'Pusat')};${esc(p.Stok_Saat_Ini)};${esc(p.Satuan)}\n`; 
            }); 
            fileName = "Data_Sisa_Stok.csv"; 
        } 
        else if(tipe === 'keuangan') { 
            if(!state.data.keuangan || state.data.keuangan.length === 0) return showInlineNotif('error', 'Data kosong!'); 
            csv += "Waktu;Ref/ID;Tipe;Nominal;Keterangan;Kasir;Cabang\n"; 
            state.data.keuangan.forEach(p => { 
                if(!p) return;
                csv += `${esc(p.Waktu)};${esc(p.ID_Transaksi)};${esc(p.Jenis_Arus)};${esc(p.Nominal)};${esc(p.Keterangan)};${esc(p.Kasir)};${esc(p.Cabang||state.cabang)}\n`; 
            }); 
            fileName = "Data_ArusKas.csv"; 
        } 
        else if(tipe === 'produk') { 
            if(!state.data.produk || state.data.produk.length === 0) return showInlineNotif('error', 'Data kosong!'); 
            csv += "ID Produk;Barcode;Nama Produk;Supplier;Kategori;Warna;Satuan;Harga Beli;Harga Jual;Stok;Min Stok;Cabang\n"; 
            state.data.produk.forEach(p => { 
                if(!p) return; // Cegah crash jika ada baris yg error
                csv += `${esc(p.ID_Produk)};${esc(p.Barcode)};${esc(p.Nama_Produk)};${esc(p.Supplier||'-')};${esc(p.Kategori)};${esc(p.Warna)};${esc(p.Satuan)};${esc(p.Harga_Beli)};${esc(p.Harga_Jual)};${esc(p.Stok_Saat_Ini)};${esc(p.Stok_Minimum)};${esc(p.Cabang||'Pusat')}\n`; 
            }); 
            fileName = "Data_Master_Produk.csv"; 
        } 
        else if(tipe === 'pelanggan') { 
            if(!state.data.pelanggan || state.data.pelanggan.length === 0) return showInlineNotif('error', 'Data kosong!'); 
            csv += "ID Pelanggan;Nama Pelanggan;No HP;Grup;Alamat;Poin;Piutang\n"; 
            state.data.pelanggan.forEach(p => { 
                if(!p) return;
                csv += `${esc(p.ID_Pelanggan)};${esc(p.Nama_Pelanggan)};${esc(p.No_HP)};${esc(p.Grup_Pelanggan)};${esc(p.Alamat)};${esc(p.Poin_Member)};${esc(p.Piutang)}\n`; 
            }); 
            fileName = "Data_Pelanggan.csv"; 
        } 
        else if(tipe === 'supplier') { 
            if(!state.data.supplier || state.data.supplier.length === 0) return showInlineNotif('error', 'Data kosong!'); 
            csv += "ID Supplier;Nama Supplier;Kontak;Alamat;Hutang\n"; 
            state.data.supplier.forEach(p => { 
                if(!p) return;
                let riwayat = state.data.pembelian ? state.data.pembelian.filter(t => t.ID_Supplier === p.ID_Supplier) : []; 
                let totalHutangReal = 0; 
                riwayat.forEach(r => { if(r.Status_Bayar === 'HUTANG') totalHutangReal += parseFloat(r.Total_Tagihan || 0); }); 
                csv += `${esc(p.ID_Supplier)};${esc(p.Nama_Supplier)};${esc(p.Kontak)};${esc(p.Alamat)};${esc(totalHutangReal)}\n`; 
            }); 
            fileName = "Data_Supplier.csv"; 
        } 
        
        if(!fileName) return showInlineNotif('error', 'Tipe Ekspor tidak dikenali!');

        // Eksekusi Download
        let link = document.createElement("a"); 
        let blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' }); 
        let url = URL.createObjectURL(blob); 
        link.setAttribute("href", url); 
        link.setAttribute("download", fileName); 
        document.body.appendChild(link); 
        link.click(); 
        document.body.removeChild(link); 
        URL.revokeObjectURL(url); // Bersihkan memori cache URL
        
        showInlineNotif('success', 'File Excel (CSV) berhasil didownload!');
        
    } catch(e) {
        console.error("Export Error: ", e);
        showInlineNotif('error', 'Gagal memproses Export: ' + e.message);
    }
}

// ====================================================================
// VIEW & FUNGSI: KEUANGAN (ARUS KAS & REKONSILIASI)
// ====================================================================
function viewKeuangan() { 
  let savedCabang = JSON.parse(localStorage.getItem('sanstech_list-gudang') || '["Pusat"]'); 
  if(!savedCabang.includes("Pusat")) savedCabang.unshift("Pusat");
  let filterCabangHtml = '';
  let roleNorm = String(state.role).toUpperCase().replace(/\s+/g, '');
  if(roleNorm === 'SUPERADMIN') {
      filterCabangHtml = `<div><label class="text-[10px] font-bold text-slate-500 uppercase">Filter Cabang</label><br><select id="keu-filter-cabang" onchange="filterKeuanganUI()" class="border border-slate-300 p-2.5 rounded-lg mt-1 font-bold outline-none bg-white focus:border-blue-500 min-w-[150px]"><option value="SEMUA">Semua Cabang</option>`;
      savedCabang.forEach(c => { filterCabangHtml += `<option value="${c}">${c}</option>`; });
      filterCabangHtml += `</select></div>`;
  } else {
      filterCabangHtml = `<div><label class="text-[10px] font-bold text-slate-500 uppercase">Cabang</label><br><input type="text" id="keu-filter-cabang" value="${state.cabang}" class="border border-slate-300 p-2.5 rounded-lg mt-1 font-bold bg-slate-100 cursor-not-allowed min-w-[150px] uppercase text-center" readonly></div>`;
  }
  
  return ` 
  <div class="bg-white p-6 rounded-2xl shadow-sm border border-slate-100 flex flex-col h-full relative">
    <div class="flex justify-between items-center mb-6">
      <h3 class="font-black text-lg text-slate-800"><i class="fa-solid fa-wallet text-blue-600 mr-2"></i> Arus Kas & Keuangan</h3>
      <button onclick="exportDataCSV('keuangan')" class="bg-emerald-50 text-emerald-600 hover:bg-emerald-500 hover:text-white font-bold px-4 py-2 rounded-xl shadow-sm transition text-xs flex items-center"><i class="fa-solid fa-file-excel mr-2"></i> Export Data</button>
    </div>
    <div class="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
      <div class="bg-emerald-50 border border-emerald-100 p-5 rounded-2xl shadow-sm">
        <p class="text-[10px] font-bold text-emerald-600 uppercase tracking-widest mb-1">Total Pemasukan (Filter)</p>
        <p class="text-2xl font-black text-emerald-700" id="k-masuk">Rp 0</p>
      </div>
      <div class="bg-red-50 border border-red-100 p-5 rounded-2xl shadow-sm">
        <p class="text-[10px] font-bold text-red-600 uppercase tracking-widest mb-1">Total Pengeluaran (Filter)</p>
        <p class="text-2xl font-black text-red-700" id="k-keluar">Rp 0</p>
      </div>
      <div class="bg-blue-600 text-white p-5 rounded-2xl shadow-md flex flex-col justify-between">
        <p class="text-[10px] font-bold text-blue-200 uppercase tracking-widest mb-1">Saldo Kas Bersih (Filter)</p>
        <p class="text-2xl font-black text-white" id="k-saldo">Rp 0</p>
      </div>
    </div>
    <div class="bg-slate-50 p-5 rounded-2xl border border-slate-200 mb-6 shadow-sm">
        <div class="flex flex-wrap gap-4 items-end mb-2">
            ${filterCabangHtml}
            <div><label class="text-[10px] font-bold text-slate-500 uppercase">Dari Tanggal</label><br><input type="date" id="keu-start" class="border border-slate-300 p-2.5 rounded-lg mt-1 font-bold outline-none bg-white focus:border-blue-500"></div>
            <div><label class="text-[10px] font-bold text-slate-500 uppercase">Sampai Tanggal</label><br><input type="date" id="keu-end" class="border border-slate-300 p-2.5 rounded-lg mt-1 font-bold outline-none bg-white focus:border-blue-500"></div>
            <div><label class="text-[10px] font-bold text-slate-500 uppercase">Jenis Arus</label><br><select id="keu-tipe" class="border border-slate-300 p-2.5 rounded-lg mt-1 font-bold outline-none bg-white focus:border-blue-500 min-w-[150px]"><option value="SEMUA">Semua Arus</option><option value="PEMASUKAN">Pemasukan Saja</option><option value="PENGELUARAN">Pengeluaran Saja</option></select></div>
            <button onclick="filterKeuanganUI()" class="bg-blue-600 hover:bg-blue-700 transition text-white px-6 py-2.5 rounded-lg font-black shadow-md"><i class="fa-solid fa-filter mr-2"></i>Filter Data</button>
        </div>
    </div>
    <div class="bg-slate-50 p-5 rounded-2xl border border-slate-200 mb-6 shadow-sm">
      <h4 class="font-black text-slate-700 mb-3 text-xs uppercase"><i class="fa-solid fa-circle-plus mr-1 text-blue-600"></i> Catat Pengeluaran Operasional Baru</h4>
      <div class="flex flex-wrap gap-3 items-end">
        <div class="flex-1 min-w-[200px]"><label class="text-[10px] font-bold text-slate-400 uppercase">Keterangan / Keperluan</label><input type="text" id="ex-ket" placeholder="Cth: Bayar Listrik, ATK, Bensin..." class="w-full border border-slate-200 p-2.5 rounded-xl mt-1 font-bold outline-none focus:border-blue-500 bg-white"></div>
        <div class="w-40"><label class="text-[10px] font-bold text-slate-400 uppercase">Nominal (Rp)</label><input type="text" inputmode="numeric" onkeyup="formatInputRibuan(this)" id="ex-nom" placeholder="0" class="w-full border border-slate-200 p-2.5 rounded-xl mt-1 font-bold outline-none focus:border-blue-500 bg-white"></div>
        <button onclick="simpanPengeluaran()" id="btn-submit-ex" class="bg-red-500 hover:bg-red-600 text-white font-bold px-6 py-2.5 rounded-xl shadow transition"><i class="fa-solid fa-minus mr-1"></i> Catat Pengeluaran</button>
      </div>
    </div>
    <div class="flex-1 overflow-auto rounded-xl border border-slate-200 bg-white">
      <table class="w-full text-left min-w-[800px]">
        <thead class="bg-slate-100 text-[10px] text-slate-500 font-black uppercase tracking-wider sticky top-0 z-10 shadow-sm">
          <tr><th class="p-4 pl-6">Tanggal & Waktu</th><th class="p-4">Ref / ID Transaksi</th><th class="p-4">Tipe Arus</th><th class="p-4">Keterangan</th><th class="p-4 pr-6 text-right">Nominal</th></tr>
        </thead>
        <tbody id="tabel-keuangan-ui" class="divide-y divide-slate-100 text-sm font-bold text-slate-700"></tbody>
      </table>
    </div>
  </div>
  `; 
}

function filterKeuanganUI() { 
    let filterCabEl = document.getElementById('keu-filter-cabang');
    let filterCab = filterCabEl ? filterCabEl.value.toUpperCase().trim() : 'SEMUA';
    
    let d = new Date(); 
    let yyyy = d.getFullYear(); 
    let mm = String(d.getMonth() + 1).padStart(2, '0'); 
    let dd = String(d.getDate()).padStart(2, '0'); 
    let todayStr = `${yyyy}-${mm}-${dd}`; 
    let elStart = document.getElementById('keu-start'); 
    let elEnd = document.getElementById('keu-end'); 
    let elTipe = document.getElementById('keu-tipe'); 
    if(elStart && !elStart.value) elStart.value = `${yyyy}-${mm}-01`; 
    if(elEnd && !elEnd.value) elEnd.value = todayStr; 
    let startVal = elStart ? elStart.value : `${yyyy}-${mm}-01`; 
    let endVal = elEnd ? elEnd.value : todayStr; 
    let tipeVal = elTipe ? elTipe.value : 'SEMUA'; 
    let startD = new Date(startVal + "T00:00:00"); 
    let endD = new Date(endVal + "T23:59:59");
    
    let html = ""; let masuk = 0; let keluar = 0; 
    if(!state.data.keuangan || state.data.keuangan.length === 0) { 
        html = `<tr><td colspan="5" class="p-10 text-center text-slate-400 font-bold">Belum ada riwayat transaksi keuangan.</td></tr>`; 
    } else { 
        let filteredData = state.data.keuangan.filter(t => {
            // SMART DETECT CABANG: Jika dari backend Cabang kosong, cocokkan dari Invoice Penjualan/PO
            let rawCabang = t.Cabang;
            if(!rawCabang || rawCabang === '-' || rawCabang === '') {
                if(t.ID_Transaksi) {
                    let refPj = state.data.penjualan.find(x => x.ID_Invoice === t.ID_Transaksi);
                    if(refPj) rawCabang = refPj.Cabang;
                    else {
                        let refPo = state.data.pembelian ? state.data.pembelian.find(x => x.ID_PO === t.ID_Transaksi) : null;
                        if(refPo) rawCabang = refPo.Cabang;
                    }
                }
            }
            
            let tCab = String(rawCabang || 'Pusat').toUpperCase().trim();
            let passCab = (filterCab === 'SEMUA' || tCab === filterCab);
            
            let rawDate = String(t.Waktu).substring(0, 10);
            let wkt;
            if(rawDate.includes('/')) {
               let p = rawDate.split('/');
               wkt = new Date(`${p[2]}-${p[1]}-${p[0]}T12:00:00`);
            } else {
               wkt = new Date(rawDate + "T12:00:00");
            }
            let passDate = (wkt >= startD && wkt <= endD);
            let passTipe = (tipeVal === 'SEMUA' || t.Jenis_Arus === tipeVal);
            
            return passDate && passTipe && passCab;
        });
        
        if(filteredData.length === 0) {
             html = `<tr><td colspan="5" class="p-10 text-center text-slate-400 font-bold">Tidak ada data pada filter ini.</td></tr>`; 
        } else { 
            filteredData.slice().reverse().forEach(t => { 
                // Render visual cabang
                let rawCabang = t.Cabang;
                if(!rawCabang || rawCabang === '-' || rawCabang === '') {
                    if(t.ID_Transaksi) {
                        let refPj = state.data.penjualan.find(x => x.ID_Invoice === t.ID_Transaksi);
                        if(refPj) rawCabang = refPj.Cabang;
                        else {
                            let refPo = state.data.pembelian ? state.data.pembelian.find(x => x.ID_PO === t.ID_Transaksi) : null;
                            if(refPo) rawCabang = refPo.Cabang;
                        }
                    }
                }
                let tCabRender = rawCabang || 'Pusat';

                let isMasuk = t.Jenis_Arus === 'PEMASUKAN'; 
                let nom = parseFloat(t.Nominal)||0; 
                if(isMasuk) masuk += nom; else keluar += nom; 
                html += `<tr class="hover:bg-slate-50 transition">
                    <td class="p-4 pl-6 text-xs text-slate-400 font-bold">${String(t.Waktu).substring(0,16)}</td>
                    <td class="p-4 text-xs font-mono text-blue-600 font-bold cursor-pointer hover:underline" onclick="navigator.clipboard.writeText('${t.ID_Transaksi}'); showInlineNotif('info', 'ID Transaksi ${t.ID_Transaksi} disalin!')" title="Klik untuk Salin ID Transaksi">${t.ID_Transaksi}</td>
                    <td class="p-4"><span class="${isMasuk?'text-emerald-600 bg-emerald-50 border-emerald-200':'text-red-600 bg-red-50 border-red-200'} px-2 py-1 rounded text-[10px] font-black border uppercase">${t.Jenis_Arus}</span></td>
                    <td class="p-4 text-xs text-slate-700">${t.Keterangan} <span class="text-[10px] text-slate-400 block font-normal mt-0.5">Kasir: ${t.Kasir||'-'} (${tCabRender})</span></td>
                    <td class="p-4 pr-6 text-right font-black ${isMasuk?'text-emerald-600':'text-red-500'}">${isMasuk?'+':'-'} ${formatRp(nom)}</td>
                </tr>`; 
            }); 
        }
    } 
    let el = document.getElementById('tabel-keuangan-ui'); 
    if(el) el.innerHTML = html; 
    if(document.getElementById('k-masuk')) { 
        document.getElementById('k-masuk').innerText = formatRp(masuk); 
        document.getElementById('k-keluar').innerText = formatRp(keluar); 
        document.getElementById('k-saldo').innerText = formatRp(masuk - keluar); 
    } 
}
async function simpanPengeluaran() { 
    let ket = document.getElementById('ex-ket').value.trim(); 
    let nom = parseAngka(document.getElementById('ex-nom').value); 
    if(!ket || !nom || nom <= 0) { showInlineNotif('error','Isi Keterangan dan Nominal dengan benar!'); return; } 
    let btn = document.getElementById('btn-submit-ex'); btn.innerText = "Menyimpan..."; btn.disabled = true; 
    let res = await requestAPIWithAuth('catatPengeluaranOperasional', { keterangan: ket, nominal: nom, kasir: state.user, cabang: state.cabang }); 
    if(res.status) { 
        showInlineNotif('success', 'Pengeluaran berhasil dicatat!');
        document.getElementById('ex-ket').value=""; document.getElementById('ex-nom').value=""; 
        syncDataLiveBackground(); 
    } else { 
        showInlineNotif('error', res.msg); 
    } 
    btn.innerHTML = '<i class="fa-solid fa-minus mr-1"></i> Catat Pengeluaran'; btn.disabled = false; 
}

// ====================================================================
// VIEW & FUNGSI: PENGATURAN SISTEM, BACKUP & INTEGRASI API
// ====================================================================
function viewPengaturan() { 
  return ` 
  <div class="bg-white p-6 rounded-2xl shadow-sm border border-slate-100 h-full flex flex-col"> 
      <div class="flex gap-4 border-b-2 border-slate-200 mb-6 font-bold text-sm overflow-x-auto pb-2">
          <div class="tab-custom active" onclick="switchPengaturanTab('profil', this)">Profil & Preferensi</div>
          <div class="tab-custom" onclick="switchPengaturanTab('printer', this)">Printer & Struk</div>
          <div class="tab-custom" onclick="switchPengaturanTab('qris', this)">Pajak & QRIS</div>
          <div class="tab-custom" onclick="switchPengaturanTab('backup', this)">Backup Database</div>
          <div class="tab-custom" onclick="switchPengaturanTab('api', this)">Integrasi API</div>
      </div> 
      <div id="pg-profil" class="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div class="bg-slate-50 p-6 rounded-2xl border border-slate-200 shadow-sm">
              <h3 class="font-black text-lg mb-4 text-slate-800"><i class="fa-solid fa-store mr-2 text-blue-500"></i>Profil Perusahaan</h3>
              <label class="text-xs font-bold text-slate-500 uppercase tracking-widest">Nama Toko / Bisnis</label>
              <input type="text" id="set-nama-toko" class="w-full border border-slate-300 p-3 rounded-xl mt-1 mb-4 font-bold bg-white focus:border-blue-500 outline-none" placeholder="sanstech POS">
              <label class="text-xs font-bold text-slate-500 uppercase tracking-widest">Alamat Lengkap Toko</label>
              <textarea id="set-alamat-toko" class="w-full border border-slate-300 p-3 rounded-xl mt-1 mb-4 font-bold bg-white focus:border-blue-500 outline-none" rows="2"></textarea>
              <button class="w-full bg-blue-600 text-white font-bold py-3 px-6 rounded-xl shadow hover:bg-blue-700 transition" onclick="simpanPengaturanLokal()"><i class="fa-solid fa-floppy-disk mr-2"></i>Simpan Profil</button>
          </div>
      </div> 
      <div id="pg-printer" class="hidden grid grid-cols-1 md:grid-cols-2 gap-6">
          <div class="bg-slate-50 p-6 rounded-2xl border border-slate-200 shadow-sm">
              <h3 class="font-black text-lg mb-4 text-slate-800"><i class="fa-solid fa-receipt mr-2 text-orange-500"></i>Kustomisasi Struk</h3>
              <label class="text-xs font-bold text-slate-500 uppercase tracking-widest">Template Pesan WhatsApp</label>
              <textarea id="set-wa-template" class="w-full border border-slate-300 p-3 rounded-xl mt-1 mb-3 font-bold bg-white focus:border-orange-500 outline-none" rows="4"></textarea>
              <label class="text-xs font-bold text-slate-500 uppercase tracking-widest">Header Struk</label>
              <input type="text" id="set-struk-header" class="w-full border border-slate-300 p-3 rounded-xl mt-1 mb-3 font-bold bg-white focus:border-orange-500 outline-none">
              <label class="text-xs font-bold text-slate-500 uppercase tracking-widest">Footer Struk</label>
              <textarea id="set-struk-footer" class="w-full border border-slate-300 p-3 rounded-xl mt-1 mb-4 font-bold bg-white focus:border-orange-500 outline-none" rows="2"></textarea>
              <button class="w-full bg-orange-500 text-white font-bold py-3 rounded-xl shadow hover:bg-orange-600 transition" onclick="simpanPengaturanLokal()"><i class="fa-solid fa-floppy-disk mr-2"></i>Simpan Format</button>
          </div>
          <div class="bg-indigo-50 p-6 rounded-2xl border border-indigo-200 shadow-sm">
              <h3 class="font-black text-lg mb-4 text-indigo-800"><i class="fa-solid fa-print mr-2 text-indigo-500"></i>Mode Printer Kasir</h3>
              <p class="text-sm text-indigo-700 mb-3 font-bold">Sistem ini menggunakan fitur cerdas (Auto-Detect) untuk memilih printer:</p>
              <div class="space-y-3">
                  <div class="bg-white p-3 rounded-xl border border-indigo-100 shadow-sm">
                      <p class="font-black text-slate-700 text-sm"><i class="fa-brands fa-bluetooth text-blue-500 mr-2"></i>Printer Bluetooth (Thermal Mini)</p>
                      <p class="text-xs text-slate-500 mt-1">Gunakan tombol <span class="bg-indigo-500 text-white px-2 py-0.5 rounded text-[10px] mx-1">Connect BT</span> di sudut kanan atas layar untuk menghubungkan sistem ke printer thermal sebelum transaksi.</p>
                  </div>
                  <div class="bg-white p-3 rounded-xl border border-indigo-100 shadow-sm">
                      <p class="font-black text-slate-700 text-sm"><i class="fa-solid fa-desktop text-slate-500 mr-2"></i>Printer USB / Komputer Standar</p>
                      <p class="text-xs text-slate-500 mt-1">Jika tombol Bluetooth tidak dikoneksikan, sistem otomatis beralih ke Mode USB. Struk akan memunculkan dialog 'Print' standar bawaan Windows/Mac.</p>
                  </div>
              </div>
          </div>
      </div> 
      <div id="pg-qris" class="hidden grid grid-cols-1 md:grid-cols-2 gap-6">
          <div class="bg-slate-50 p-6 rounded-2xl border border-slate-200 shadow-sm">
              <h3 class="font-black text-lg mb-4 text-slate-800"><i class="fa-solid fa-percent mr-2 text-red-500"></i>Pengaturan Pajak PPN</h3>
              <label class="text-xs font-bold text-slate-500 uppercase tracking-widest">Besaran Pajak PPN (%)</label>
              <input type="number" id="set-pajak" class="w-full border border-slate-300 p-3 rounded-xl mt-1 mb-4 font-bold bg-white focus:border-red-500 outline-none" placeholder="Cth: 11" value="0">
              <button class="w-full bg-red-500 text-white font-bold py-3 px-6 rounded-xl shadow hover:bg-red-600 transition" onclick="simpanPengaturanLokal()"><i class="fa-solid fa-floppy-disk mr-2"></i>Simpan Pajak</button>
          </div>
          <div class="bg-slate-50 p-6 rounded-2xl border border-slate-200 shadow-sm">
              <h3 class="font-black text-lg mb-4 text-slate-800"><i class="fa-solid fa-qrcode mr-2 text-emerald-500"></i>QRIS Statis</h3>
              <div onclick="document.getElementById('qris-file-input').click()" class="border-2 border-dashed border-emerald-300 rounded-2xl p-4 text-center mb-4 bg-emerald-50 cursor-pointer hover:bg-emerald-100 transition relative overflow-hidden group">
                  <img id="qris-img-preview" src="" class="hidden mx-auto max-h-24 object-contain relative z-10">
                  <div id="qris-placeholder" class="relative z-10">
                      <i class="fa-solid fa-qrcode text-3xl text-emerald-400 mb-2 group-hover:scale-110 transition"></i>
                      <p class="text-xs font-bold text-emerald-600">Pilih Gambar QRIS</p>
                  </div>
              </div>
          </div>
      </div> 
      <div id="pg-backup" class="hidden grid grid-cols-1 gap-6">
          <div class="bg-slate-50 p-8 rounded-2xl border border-slate-200 shadow-sm text-center max-w-xl mx-auto w-full mt-6">
              <div class="w-20 h-20 bg-indigo-100 text-indigo-600 rounded-full flex items-center justify-center text-4xl mx-auto mb-4 shadow-inner"><i class="fa-solid fa-cloud-arrow-down"></i></div>
              <h3 class="font-black text-2xl mb-2 text-slate-800">Backup Seluruh Database</h3>
              <p class="text-sm text-slate-500 mb-6 font-medium">Download cadangan seluruh data sistem (Produk, Transaksi Penjualan, PO, Pelanggan, dan Keuangan) ke dalam format terenkripsi JSON. Simpan di tempat yang aman.</p>
              <button class="w-full bg-indigo-600 text-white font-black py-4 px-6 rounded-xl shadow-lg hover:bg-indigo-700 transition hover:scale-[1.02]" onclick="backupDataJSON()"><i class="fa-solid fa-download mr-2"></i> EKSPOR DATABASE (JSON)</button>
          </div>
      </div>
      <div id="pg-api" class="hidden grid grid-cols-1 md:grid-cols-2 gap-6">
          <div class="bg-slate-50 p-6 rounded-2xl border border-slate-200 shadow-sm">
              <h3 class="font-black text-lg mb-4 text-slate-800"><i class="fa-solid fa-network-wired mr-2 text-slate-600"></i>Konfigurasi API & Webhook</h3>
              <label class="text-xs font-bold text-slate-500 uppercase tracking-widest">API Key Gateway (WA / SMS)</label>
              <input type="text" id="set-api-key" class="w-full border border-slate-300 p-3 rounded-xl mt-1 mb-4 font-bold bg-white focus:border-slate-800 outline-none" placeholder="Masukkan API Key...">
              <label class="text-xs font-bold text-slate-500 uppercase tracking-widest">Webhook URL Endpoint</label>
              <input type="text" id="set-webhook" class="w-full border border-slate-300 p-3 rounded-xl mt-1 mb-6 font-bold bg-white focus:border-slate-800 outline-none" placeholder="https://domain.com/webhook">
              <button class="w-full bg-slate-800 text-white font-bold py-3 px-6 rounded-xl shadow hover:bg-slate-900 transition" onclick="simpanPengaturanLokal()"><i class="fa-solid fa-plug mr-2"></i>Simpan Integrasi</button>
          </div>
      </div>
  </div> `; 
}
function switchPengaturanTab(tab, el) { 
    ['profil','printer','qris','backup','api'].forEach(t => document.getElementById('pg-'+t).classList.add('hidden')); 
    el.parentElement.querySelectorAll('.tab-custom').forEach(e => e.classList.remove('active')); 
    document.getElementById('pg-'+tab).classList.remove('hidden'); 
    el.classList.add('active'); 
}
function muatPengaturanLokal() { 
    let nm = localStorage.getItem('sanstech_nama_toko'); if(nm && document.getElementById('set-nama-toko')) document.getElementById('set-nama-toko').value = nm; 
    let al = localStorage.getItem('sanstech_alamat_toko'); if(al && document.getElementById('set-alamat-toko')) document.getElementById('set-alamat-toko').value = al; 
    let sh = localStorage.getItem('sanstech_struk_header'); if(sh && document.getElementById('set-struk-header')) document.getElementById('set-struk-header').value = sh; 
    let sf = localStorage.getItem('sanstech_struk_footer'); if(sf && document.getElementById('set-struk-footer')) document.getElementById('set-struk-footer').value = sf; 
    let wa = localStorage.getItem('sanstech_wa_template'); if(wa && document.getElementById('set-wa-template')) document.getElementById('set-wa-template').value = wa; 
    let qris = localStorage.getItem('sanstech_qris_image'); if(qris && document.getElementById('qris-img-preview')) { document.getElementById('qris-img-preview').src = qris; document.getElementById('qris-img-preview').classList.remove('hidden'); document.getElementById('qris-placeholder').classList.add('hidden'); } 
    let pjk = localStorage.getItem('sanstech_pajak'); if(pjk && document.getElementById('set-pajak')) document.getElementById('set-pajak').value = pjk; 
    let apik = localStorage.getItem('sanstech_api_key'); if(apik && document.getElementById('set-api-key')) document.getElementById('set-api-key').value = apik; 
    let webh = localStorage.getItem('sanstech_webhook'); if(webh && document.getElementById('set-webhook')) document.getElementById('set-webhook').value = webh; 
    let allowAllStock = canViewAllStock();
    if(allowAllStock) {
        let savedCabang = JSON.parse(localStorage.getItem('sanstech_list-gudang') || '["Pusat"]'); 
        if(!savedCabang.includes("Pusat")) savedCabang.unshift("Pusat");
        let opsiCabangHtml = `<option value="SEMUA">Semua Cabang (All Gudang)</option>`; 
        savedCabang.forEach(c => { opsiCabangHtml += `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`; });
        let filterStok = document.getElementById('stok-filter-cabang');
        if(filterStok && filterStok.tagName === 'SELECT') {
            let currentVal = filterStok.value || 'SEMUA';
            filterStok.innerHTML = opsiCabangHtml;
            filterStok.value = currentVal;
        }
        let filterProd = document.getElementById('filter-cabang-produk');
        if(filterProd && filterProd.tagName === 'SELECT') {
            let currentVal = filterProd.value || 'SEMUA';
            filterProd.innerHTML = opsiCabangHtml;
            filterProd.value = currentVal;
        }
    }
}
async function simpanPengaturanLokal() { 
    try {
        showInlineNotif('info', 'Menyimpan Pengaturan ke Cloud...');
        let payload = {};
        let idMap = {
            'set-nama-toko': 'sanstech_nama_toko',
            'set-alamat-toko': 'sanstech_alamat_toko',
            'set-struk-header': 'sanstech_struk_header',
            'set-struk-footer': 'sanstech_struk_footer',
            'set-wa-template': 'sanstech_wa_template',
            'set-pajak': 'sanstech_pajak',
            'set-api-key': 'sanstech_api_key',
            'set-webhook': 'sanstech_webhook'
        };
        for (let htmlId in idMap) {
            let el = document.getElementById(htmlId);
            if (el) {
                let dbKey = idMap[htmlId];
                localStorage.setItem(dbKey, el.value);
                payload[dbKey] = el.value;
            }
        }
        let res = await requestAPIWithAuth('simpanPengaturan', payload);
        if (res && res.status) {
            showInlineNotif('success', 'Pengaturan Berhasil Disimpan Permanen!'); 
        } else {
            showInlineNotif('error', 'Gagal simpan ke server: ' + (res.msg || 'Error API'));
        }
    } catch(err) {
        showInlineNotif('error', 'Error Sistem: ' + err.message);
    }
}  
function handleQRISUpload(event) { 
    let file = event.target.files[0]; if(!file) return; 
    let reader = new FileReader(); reader.onload = function(e) { 
        let img = new Image(); img.onload = function() { 
            let canvas = document.createElement('canvas'); let MAX_WIDTH = 400; let scaleSize = MAX_WIDTH / img.width; canvas.width = MAX_WIDTH; canvas.height = img.height * scaleSize; 
            let ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0, canvas.width, canvas.height); 
            let base64 = canvas.toDataURL("image/jpeg", 0.6); 
            document.getElementById('qris-img-preview').src = base64; document.getElementById('qris-img-preview').classList.remove('hidden'); 
            if(document.getElementById('qris-placeholder')) document.getElementById('qris-placeholder').classList.add('hidden'); 
            try { 
                localStorage.setItem('sanstech_qris_image', base64); 
                showInlineNotif('info', 'Mengunggah QRIS...');
                requestAPIWithAuth('simpanPengaturan', {'sanstech_qris_image': base64}).then(res => {
                    if(res.status) showInlineNotif('success','QRIS Tersimpan di Cloud!');
                });
            } catch(e) { showInlineNotif('error','Gagal simpan!'); } 
        }; img.src = e.target.result; 
    }; reader.readAsDataURL(file); 
}
function backupDataJSON() {
    showInlineNotif('info', 'Menyiapkan file Backup...');
    setTimeout(() => {
        try {
            let dataStr = JSON.stringify(state.data, null, 2);
            let blob = new Blob([dataStr], { type: "application/json" });
            let url = URL.createObjectURL(blob);
            let a = document.createElement('a');
            a.href = url;
            let dNow = new Date();
            let localDate = new Date(dNow.getTime() - (dNow.getTimezoneOffset() * 60000)).toISOString().split('T')[0];
            a.download = `Backup_sanstech_${localDate}.json`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            showInlineNotif('success', 'Backup Database berhasil diunduh!');
        } catch(err) {
            showInlineNotif('error', 'Gagal memproses Backup: ' + err.message);
        }
    }, 500);
}

// ====================================================================
// VIEW & FUNGSI: KONFIGURASI DATA MASTER
// ====================================================================
function viewDataMaster() { 
  let loadList = (idKey, defaultVal, title) => { 
      let rawData = localStorage.getItem('sanstech_' + idKey);
      let arr = [];
      try {
          arr = JSON.parse(rawData);
          if(!Array.isArray(arr)) arr = [];
      } catch(e) {
          arr = [];
      }
      if(arr.length === 0 || !arr.includes(defaultVal)) {
          arr.unshift(defaultVal); 
      }
      let liHtml = ''; 
      arr.forEach((item) => { 
          let isDefault = (item === defaultVal);
          let safeItem = String(item).replace(/'/g, "\\'");
          let btnHapus = isDefault ? `<span class="text-[9px] bg-slate-100 text-slate-400 px-2 py-0.5 rounded font-black border border-slate-200 uppercase">Sistem</span>` : `<button onclick="hapusMasterLokal('${idKey}', '${safeItem}', '${title}')" class="text-red-400 hover:text-red-600 transition bg-red-50 w-6 h-6 rounded flex items-center justify-center border border-red-100" title="Hapus"><i class="fa-solid fa-trash text-[10px]"></i></button>`;
          liHtml += `<li class="flex justify-between items-center bg-white border border-slate-100 p-2.5 rounded-lg shadow-sm mb-1.5 hover:border-blue-200 transition"><span class="font-bold text-slate-700 text-xs">${item}</span>${btnHapus}</li>`; 
      }); 
      return liHtml; 
  }; 
  return `
  <div class="bg-white p-6 rounded-2xl shadow-sm border border-slate-100 flex flex-col h-full relative overflow-y-auto">
      <h3 class="font-black text-xl text-slate-800 mb-6"><i class="fa-solid fa-database text-blue-600 mr-2"></i> Konfigurasi Data Master</h3>
      <div class="bg-blue-50 border border-blue-200 text-blue-800 p-4 rounded-xl mb-6 text-xs font-bold flex items-center shadow-inner">
         <i class="fa-solid fa-cloud-arrow-up text-2xl mr-3 text-blue-500"></i>
         <p>Data master yang ditambah/dihapus di sini akan otomatis disinkronkan ke Cloud. Konfigurasi tidak akan hilang meskipun ganti HP.</p>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          <div class="bg-slate-50 p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col">
              <h4 class="font-black text-slate-700 mb-4 border-b border-slate-200 pb-3 flex items-center justify-between">
                  <span><i class="fa-solid fa-tags text-blue-500 mr-2"></i>Kategori Produk</span>
                  <button onclick="tambahMasterLokal('Kategori', 'list-kat')" class="text-blue-600 hover:text-blue-800 transition transform hover:scale-110"><i class="fa-solid fa-circle-plus text-xl"></i></button>
              </h4>
              <ul class="flex-1 overflow-y-auto pr-1 max-h-40" id="ui-list-kat">${loadList('list-kat', 'Umum', 'Kategori')}</ul>
          </div>
          <div class="bg-slate-50 p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col">
              <h4 class="font-black text-slate-700 mb-4 border-b border-slate-200 pb-3 flex items-center justify-between">
                  <span><i class="fa-solid fa-warehouse text-emerald-500 mr-2"></i>Gudang & Cabang</span>
                  <button onclick="tambahMasterLokal('Gudang Cabang', 'list-gudang')" class="text-emerald-600 hover:text-emerald-800 transition transform hover:scale-110"><i class="fa-solid fa-circle-plus text-xl"></i></button>
              </h4>
              <ul class="flex-1 overflow-y-auto pr-1 max-h-40" id="ui-list-gudang">${loadList('list-gudang', 'Pusat', 'Cabang')}</ul>
          </div>
          <div class="bg-slate-50 p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col">
              <h4 class="font-black text-slate-700 mb-4 border-b border-slate-200 pb-3 flex items-center justify-between">
                  <span><i class="fa-solid fa-scale-balanced text-orange-500 mr-2"></i>Satuan (UoM)</span>
                  <button onclick="tambahMasterLokal('Satuan UoM', 'list-satuan')" class="text-orange-600 hover:text-orange-800 transition transform hover:scale-110"><i class="fa-solid fa-circle-plus text-xl"></i></button>
              </h4>
              <ul class="flex-1 overflow-y-auto pr-1 max-h-40" id="ui-list-satuan">${loadList('list-satuan', 'Pcs', 'Satuan')}</ul>
          </div>
          <div class="bg-slate-50 p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col">
              <h4 class="font-black text-slate-700 mb-4 border-b border-slate-200 pb-3 flex items-center justify-between">
                  <span><i class="fa-solid fa-credit-card text-purple-500 mr-2"></i>Metode Bayar</span>
                  <button onclick="tambahMasterLokal('Metode Bayar', 'list-metode')" class="text-purple-600 hover:text-purple-800 transition transform hover:scale-110"><i class="fa-solid fa-circle-plus text-xl"></i></button>
              </h4>
              <ul class="flex-1 overflow-y-auto pr-1 max-h-40" id="ui-list-metode">${loadList('list-metode', 'Tunai', 'Metode Bayar')}</ul>
          </div>
          
          <!-- INI TAMBAHAN DATA MASTER UNTUK ROLE / JABATAN -->
          <div class="bg-slate-50 p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col">
              <h4 class="font-black text-slate-700 mb-4 border-b border-slate-200 pb-3 flex items-center justify-between">
                  <span><i class="fa-solid fa-user-tag text-teal-500 mr-2"></i>Role / Jabatan</span>
                  <button onclick="tambahMasterLokal('Role Jabatan', 'list-role')" class="text-teal-600 hover:text-teal-800 transition transform hover:scale-110"><i class="fa-solid fa-circle-plus text-xl"></i></button>
              </h4>
              <ul class="flex-1 overflow-y-auto pr-1 max-h-40" id="ui-list-role">${loadList('list-role', 'KASIR', 'Role Jabatan')}</ul>
          </div>

      </div>
  </div>`; 
}

// ====================================================================
// VIEW & FUNGSI: PROFIL AKUN & MANAJEMEN KARYAWAN
// ====================================================================
const AKUN_MENU_OPTIONS = [
    {id: 'dashboard', label: 'Dashboard'}, {id: 'pos', label: 'POS Kasir'},
    {id: 'penjualan', label: 'Penjualan / SO'}, {id: 'produk', label: 'Produk Master'},
    {id: 'stok', label: 'Kelola Stok'}, {id: 'all_gudang', label: 'Cek Stok All Gudang'},
    {id: 'pelanggan', label: 'Pelanggan'}, {id: 'supplier', label: 'Supplier'},
    {id: 'pembelian', label: 'Pembelian (PO)'}, {id: 'laporan', label: 'Laporan Bisnis'},
    {id: 'keuangan', label: 'Keuangan'}, {id: 'datamaster', label: 'Data Master'},
    {id: 'pengaturan', label: 'Pengaturan'}, {id: 'akun', label: 'Profil Akun'}
];

function viewAkun() { 
  let savedCabang = JSON.parse(localStorage.getItem('sanstech_list-gudang') || '["Pusat"]'); 
  if(!savedCabang.includes("Pusat")) savedCabang.unshift("Pusat");
  let opsiCabang = `<option value="SEMUA">SEMUA (Cek Stok All Gudang)</option>`;
  savedCabang.forEach(cab => opsiCabang += `<option value="${escapeHtml(cab)}">${escapeHtml(cab)}</option>`); 
  
  let savedRole = JSON.parse(localStorage.getItem('sanstech_list-role') || '["STAFF", "KASIR", "ADMIN"]');
  ['STAFF', 'KASIR', 'ADMIN'].forEach(reqR => {
      if (!savedRole.map(r => r.toUpperCase()).includes(reqR)) savedRole.push(reqR);
  });
  let opsiRole = ""; savedRole.forEach(r => opsiRole += `<option value="${escapeHtml(r.toUpperCase())}">${escapeHtml(r)}</option>`);

  let superAdmin = isSuperAdmin();
  let roleNorm = getRoleNorm();
  let badgeMyRole = superAdmin ? 'bg-gradient-to-r from-purple-600 to-indigo-600' : (canViewAllStock() ? 'bg-gradient-to-r from-emerald-600 to-teal-600' : 'bg-blue-600');
  let cbHtml = AKUN_MENU_OPTIONS.map(m => `<label class="flex items-center gap-1.5 cursor-pointer p-1"><input type="checkbox" class="cb-akses w-3.5 h-3.5 text-emerald-600" value="${m.id}" ${m.id === 'all_gudang' ? '' : 'checked'}> <span class="text-[10px] ${m.id === 'all_gudang' ? 'text-indigo-700 font-black' : 'text-slate-700 font-bold'}">${m.label}</span></label>`).join('');

  let akunList = state.data.akun || [];
  let hasRizky = akunList.some(a => String(a.Username || '').trim().toLowerCase() === 'rizky');
  let hasAndy = akunList.some(a => String(a.Username || '').trim().toLowerCase() === 'andy');
  let quickProvisionHtml = (superAdmin && (!hasRizky || !hasAndy)) ? `
      <div class="bg-gradient-to-r from-indigo-50 via-blue-50 to-emerald-50 p-4 rounded-2xl border border-indigo-200 mb-6 shadow-sm flex flex-col md:flex-row justify-between md:items-center gap-3">
          <div>
              <p class="text-xs font-extrabold text-indigo-900 flex items-center gap-1.5"><i class="fa-solid fa-bolt text-amber-500"></i> Aktivasi Cepat 2 ID Khusus (Cek Stok All Gudang)</p>
              <p class="text-[11px] font-bold text-slate-600 mt-1">
                  Status:
                  <span class="${hasRizky ? 'text-emerald-600' : 'text-rose-600'} font-black">rizky (${hasRizky ? 'Aktif' : 'Belum Dibuat'})</span> •
                  <span class="${hasAndy ? 'text-emerald-600' : 'text-rose-600'} font-black">andy (${hasAndy ? 'Aktif' : 'Belum Dibuat'})</span>
              </p>
              <p class="text-[10px] text-slate-500 mt-0.5">Role: <b class="text-emerald-700">STAFF (Non-Admin)</b> • Password: <b class="font-mono text-indigo-700">rizky123</b> & <b class="font-mono text-indigo-700">andy123</b> (Bisa Cek Stok All Gudang & Tracking Tipe, TANPA akses Harga Modal, Laba, Keuangan, Laporan, & Kelola Karyawan)</p>
          </div>
          <button onclick="buatAkunCepatRizkyAndy()" id="btn-quick-rzk-andy" class="bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-700 hover:to-blue-700 text-white font-extrabold px-4 py-2.5 rounded-xl text-xs shadow-md transition shrink-0 flex items-center justify-center gap-2"><i class="fa-solid fa-user-plus"></i> 1-Klik Buat ID Rizky & Andy</button>
      </div>
  ` : '';
  
  return `
  <div class="p-2 md:p-4 flex flex-col lg:flex-row gap-6 h-full overflow-y-auto">
      <div class="w-full lg:w-1/3 flex flex-col gap-6">
          <div class="bg-white p-6 rounded-2xl shadow-sm border border-slate-100 flex flex-col items-center text-center relative overflow-hidden">
              <div class="absolute top-0 w-full h-24 bg-gradient-to-r from-slate-900 via-indigo-900 to-blue-700"></div>
              <div class="w-24 h-24 bg-white rounded-full p-2 relative z-10 mt-6 shadow-md">
                  <div class="w-full h-full bg-blue-50 text-blue-600 rounded-full flex items-center justify-center text-4xl"><i class="fa-solid fa-user-shield"></i></div>
              </div>
              <h3 class="font-black text-2xl text-slate-800 mt-4 uppercase tracking-tight">${escapeHtml(state.user)}</h3>
              <p class="text-[10px] font-black text-white ${badgeMyRole} px-3.5 py-1 rounded-full uppercase tracking-widest mt-2 shadow-sm">${escapeHtml(state.role)}</p>
              <p class="text-xs font-bold text-slate-500 mt-3 bg-slate-50 px-3 py-1.5 rounded-lg border border-slate-100"><i class="fa-solid fa-location-dot mr-1 text-blue-600"></i> ${canViewAllStock() ? 'ALL GUDANG (' + escapeHtml(state.cabang || 'Pusat') + ')' : escapeHtml(state.cabang || 'Pusat')}</p>
          </div>
          <div class="bg-white p-6 rounded-2xl shadow-sm border border-slate-100">
              <h4 class="font-black text-slate-800 mb-4 border-b border-slate-100 pb-3"><i class="fa-solid fa-lock text-orange-500 mr-2"></i> Ubah Kata Sandi</h4>
              <div class="space-y-3 mb-6">
                  <div><label class="text-[10px] font-bold text-slate-500 uppercase tracking-widest">Password Lama</label><input type="password" id="pass-lama" class="w-full border border-slate-300 p-3 rounded-xl mt-1 font-bold outline-none focus:border-orange-500 bg-slate-50"></div>
                  <div><label class="text-[10px] font-bold text-slate-500 uppercase tracking-widest">Password Baru</label><input type="password" id="pass-baru" class="w-full border border-slate-300 p-3 rounded-xl mt-1 font-bold outline-none focus:border-orange-500 bg-slate-50"></div>
              </div>
              <button onclick="ubahPassProfile()" class="w-full bg-slate-800 text-white font-bold py-3.5 rounded-xl shadow-md hover:bg-slate-900 transition flex items-center justify-center gap-2"><i class="fa-solid fa-key"></i> Simpan Password Baru</button>
          </div>
          <button onclick="bukaModalConfirm('Logout', 'Yakin ingin keluar?', 'logout', prosesLogout)" class="w-full bg-red-50 text-red-600 font-black py-4 rounded-2xl shadow-sm hover:bg-red-600 hover:text-white transition border border-red-200"><i class="fa-solid fa-power-off mr-2 text-lg"></i> KELUAR APLIKASI</button>
      </div>
      ${superAdmin ? `
      <div class="w-full lg:w-2/3 flex flex-col gap-6">
          <div class="bg-white p-6 rounded-2xl shadow-sm border border-slate-100 flex-1">
              <div class="flex flex-wrap justify-between items-center gap-2 mb-5 border-b border-slate-100 pb-4">
                  <div>
                      <h3 class="font-black text-lg text-slate-800"><i class="fa-solid fa-users-gear text-emerald-500 mr-2"></i> Kelola Karyawan & Hak Akses</h3>
                      <p class="text-[11px] font-semibold text-slate-400">Khusus Superadmin: Tambah, Edit Role/Menu, Reset Password, Nonaktifkan, atau Hapus akun.</p>
                  </div>
                  <span class="text-[10px] font-extrabold bg-purple-50 text-purple-700 border border-purple-200 px-3 py-1 rounded-full uppercase"><i class="fa-solid fa-crown mr-1"></i>Kontrol Superadmin</span>
              </div>
              ${quickProvisionHtml}
              <div class="bg-slate-50 p-5 rounded-2xl border border-slate-200 mb-6 shadow-sm">
                  <h4 class="text-xs font-black text-slate-600 uppercase mb-4">Tambah Akun Baru</h4>
                  <div id="akun-inline-notif" class="hidden text-xs font-bold p-3 rounded-lg mb-4 border block"></div>
                  <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3 mb-4">
                      <div class="lg:col-span-1"><label class="text-[10px] font-bold text-slate-500 uppercase">ID Karyawan</label><input type="text" id="ak-id" placeholder="Cth: ID-01" class="w-full border border-slate-300 p-2.5 rounded-lg mt-1 text-sm font-bold bg-white focus:border-emerald-500 outline-none"></div>
                      <div class="lg:col-span-1"><label class="text-[10px] font-bold text-slate-500 uppercase">Username</label><input type="text" id="ak-user" class="w-full border border-slate-300 p-2.5 rounded-lg mt-1 text-sm font-bold bg-white focus:border-emerald-500 outline-none"></div>
                      <div class="lg:col-span-1"><label class="text-[10px] font-bold text-slate-500 uppercase">Password</label><input type="password" id="ak-pass" class="w-full border border-slate-300 p-2.5 rounded-lg mt-1 text-sm font-bold bg-white focus:border-emerald-500 outline-none"></div>
                      <div class="lg:col-span-1"><label class="text-[10px] font-bold text-slate-500 uppercase">Role / Jabatan</label><select id="ak-role" class="w-full border border-slate-300 p-2.5 rounded-lg mt-1 text-sm font-bold bg-white focus:border-emerald-500 outline-none">${opsiRole}</select></div>
                      <div class="lg:col-span-1"><label class="text-[10px] font-bold text-slate-500 uppercase">Akses Cabang</label><select id="ak-cabang" class="w-full border border-slate-300 p-2.5 rounded-lg mt-1 text-sm font-bold bg-white focus:border-emerald-500 outline-none">${opsiCabang}</select></div>
                      <div class="lg:col-span-5 mt-2 bg-white p-3 rounded-lg border border-slate-200">
                          <label class="text-[10px] font-black text-emerald-600 uppercase mb-2 block border-b pb-1">Buka Akses Menu (Centang yang diizinkan)</label>
                          <div class="grid grid-cols-2 md:grid-cols-4 gap-2">${cbHtml}</div>
                      </div>
                  </div>
                  <button onclick="simpanKaryawanBaru()" id="btn-submit-akun" class="bg-emerald-600 text-white font-bold px-6 py-2.5 rounded-xl text-sm shadow-md hover:bg-emerald-700 transition flex items-center mt-2"><i class="fa-solid fa-user-plus mr-2"></i> Tambah Akun</button>
              </div>
              <div class="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                  <table class="w-full text-left min-w-[720px]">
                      <thead class="bg-slate-100 text-[10px] text-slate-500 font-black uppercase tracking-wider">
                          <tr><th class="p-4 pl-5">ID Karyawan</th><th class="p-4">Username</th><th class="p-4">Role</th><th class="p-4">Cabang / Akses</th><th class="p-4 text-center">Status</th><th class="p-4 pr-5 text-center">Aksi</th></tr>
                      </thead>
                      <tbody class="text-sm font-bold text-slate-700 divide-y divide-slate-100">
                          ${akunList.length > 0 ? akunList.map(a => {
                              let rC = getRoleNorm(a.Role);
                              let badgeRole = rC === 'SUPERADMIN' ? 'bg-purple-100 text-purple-700 border-purple-200' : (rC === 'ADMIN' ? 'bg-blue-100 text-blue-700 border-blue-200' : 'bg-slate-100 text-slate-600 border-slate-200');
                              let isAktif = String(a.Status_Aktif || 'Aktif').trim().toLowerCase() === 'aktif';
                              let statusColor = isAktif ? 'text-emerald-600 bg-emerald-50 border-emerald-200' : 'text-rose-600 bg-rose-50 border-rose-200';
                              let hasAll = String(a.Cabang || '').toUpperCase().trim() === 'SEMUA' || String(a.Akses_Menu || '').toLowerCase().includes('all_gudang') || ['RIZKY', 'ANDY'].includes(String(a.Username || '').trim().toUpperCase());
                              let badgeAll = hasAll && rC !== 'SUPERADMIN' ? `<span class="text-[9px] bg-emerald-50 text-emerald-700 border border-emerald-200 px-1.5 py-0.5 rounded ml-1 font-extrabold">ALL GUDANG</span>` : '';
                              let isSelf = String(a.Username || '').trim().toLowerCase() === String(state.user || '').trim().toLowerCase();
                              let safeU = escapeJsStr(a.Username);
                              let aksesPreview = a.Akses_Menu ? `<p class="text-[9px] text-slate-400 font-semibold mt-0.5 max-w-[200px] truncate" title="${escapeHtml(a.Akses_Menu)}">${escapeHtml(a.Akses_Menu)}</p>` : '';
                              return `<tr class="hover:bg-slate-50 transition">
                                  <td class="p-3.5 pl-5 text-slate-500 font-mono text-xs">${escapeHtml(a.ID_Karyawan || '-')}</td>
                                  <td class="p-3.5 text-slate-800">${escapeHtml(a.Username)} ${isSelf ? '<span class="text-[9px] bg-blue-50 text-blue-600 border border-blue-200 px-1.5 py-0.5 rounded ml-1">Anda</span>' : ''}</td>
                                  <td class="p-3.5"><span class="px-2 py-1 rounded text-[10px] border ${badgeRole} font-black uppercase">${escapeHtml(a.Role)}</span></td>
                                  <td class="p-3.5 text-xs text-blue-600"><div>${escapeHtml(a.Cabang || 'Pusat')} ${badgeAll}</div>${aksesPreview}</td>
                                  <td class="p-3.5 text-center"><span class="px-2.5 py-1 rounded-full text-[10px] font-black border ${statusColor} inline-flex items-center gap-1"><i class="fa-solid fa-circle text-[6px]"></i>${isAktif ? 'Aktif' : 'Nonaktif'}</span></td>
                                  <td class="p-3.5 pr-5 text-center whitespace-nowrap">
                                      <div class="inline-flex items-center gap-1.5">
                                          <button onclick="bukaModalEditAkun('${safeU}')" class="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 hover:bg-blue-600 hover:text-white border border-blue-100 transition inline-flex items-center justify-center" title="Edit Akun & Hak Akses"><i class="fa-solid fa-pen text-[11px]"></i></button>
                                          ${!isSelf ? `
                                          <button onclick="toggleStatusAkun('${safeU}')" class="w-8 h-8 rounded-lg ${isAktif ? 'bg-amber-50 text-amber-600 hover:bg-amber-500 border-amber-200' : 'bg-emerald-50 text-emerald-600 hover:bg-emerald-600 border-emerald-200'} hover:text-white border transition inline-flex items-center justify-center" title="${isAktif ? 'Nonaktifkan Akun' : 'Aktifkan Akun'}"><i class="fa-solid ${isAktif ? 'fa-user-slash' : 'fa-user-check'} text-[11px]"></i></button>
                                          <button onclick="konfirmasiHapusAkun('${safeU}')" class="w-8 h-8 rounded-lg bg-rose-50 text-rose-600 hover:bg-rose-600 hover:text-white border border-rose-200 transition inline-flex items-center justify-center" title="Hapus Akun Permanen"><i class="fa-solid fa-trash text-[11px]"></i></button>
                                          ` : `<span class="text-[10px] text-slate-400 font-semibold px-1.5">Aktif</span>`}
                                      </div>
                                  </td>
                              </tr>`;
                          }).join('') : `<tr><td colspan="6" class="p-8 text-center text-slate-400 font-bold">Belum ada data Karyawan</td></tr>`}
                      </tbody>
                  </table>
              </div>
          </div>
      </div>
      ` : `
      <div class="w-full lg:w-2/3 flex flex-col gap-6">
          <div class="bg-white p-6 rounded-2xl shadow-sm border border-slate-100">
              <div class="flex items-center gap-3 mb-4 border-b border-slate-100 pb-4">
                  <div class="w-11 h-11 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center text-xl"><i class="fa-solid fa-shield-halved"></i></div>
                  <div>
                      <h3 class="font-extrabold text-base text-slate-900">Ringkasan Hak Akses Akun Anda</h3>
                      <p class="text-xs text-slate-500">Pengelolaan akun karyawan hanya dapat dilakukan oleh <b>SUPERADMIN</b>.</p>
                  </div>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div class="bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                      <p class="text-[10px] font-extrabold text-slate-400 uppercase">Cakupan Stok Gudang</p>
                      <p class="font-extrabold text-slate-800 mt-1">${canViewAllStock() ? 'Semua Cabang (All Gudang)' : escapeHtml(state.cabang || 'Pusat')}</p>
                  </div>
                  <div class="bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                      <p class="text-[10px] font-extrabold text-slate-400 uppercase">Level Jabatan</p>
                      <p class="font-extrabold text-slate-800 mt-1">${escapeHtml(state.role)}</p>
                  </div>
              </div>
          </div>
      </div>
      `}
  </div>
  `; 
}

function bukaModalEditAkun(username) {
    if (!isSuperAdmin()) return showInlineNotif('error', 'Hanya SUPERADMIN yang dapat mengedit akun karyawan!');
    let akun = (state.data.akun || []).find(a => String(a.Username || '').trim().toLowerCase() === String(username || '').trim().toLowerCase());
    if (!akun) return showInlineNotif('error', 'Data akun tidak ditemukan!');

    let savedCabang = JSON.parse(localStorage.getItem('sanstech_list-gudang') || '["Pusat"]');
    if (!savedCabang.includes('Pusat')) savedCabang.unshift('Pusat');
    let cabSel = document.getElementById('edit-ak-cabang');
    let cabOpts = `<option value="SEMUA">SEMUA (Cek Stok All Gudang)</option>`;
    savedCabang.forEach(c => { cabOpts += `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`; });
    if (akun.Cabang && akun.Cabang !== 'SEMUA' && !savedCabang.includes(akun.Cabang)) {
        cabOpts += `<option value="${escapeHtml(akun.Cabang)}">${escapeHtml(akun.Cabang)}</option>`;
    }
    cabSel.innerHTML = cabOpts;

    let savedRole = JSON.parse(localStorage.getItem('sanstech_list-role') || '["STAFF", "KASIR", "ADMIN"]');
    ['STAFF', 'KASIR', 'ADMIN', 'SUPERADMIN'].forEach(reqR => {
        if (!savedRole.map(r => r.toUpperCase()).includes(reqR)) savedRole.push(reqR);
    });
    let roleSel = document.getElementById('edit-ak-role');
    roleSel.innerHTML = savedRole.map(r => `<option value="${escapeHtml(r.toUpperCase())}">${escapeHtml(r.toUpperCase())}</option>`).join('');

    document.getElementById('edit-ak-old-user').value = akun.Username;
    document.getElementById('edit-ak-user').value = akun.Username;
    document.getElementById('edit-ak-id').value = akun.ID_Karyawan || '';
    roleSel.value = getRoleNorm(akun.Role) === 'SUPERADMIN' ? 'SUPERADMIN' : String(akun.Role || 'STAFF').toUpperCase().trim();
    cabSel.value = akun.Cabang || 'Pusat';
    document.getElementById('edit-ak-status').value = String(akun.Status_Aktif || 'Aktif').trim().toLowerCase() === 'aktif' ? 'Aktif' : 'Nonaktif';
    document.getElementById('edit-ak-pass').value = '';

    let existingAkses = akun.Akses_Menu ? String(akun.Akses_Menu).split(',').map(s => s.trim().toLowerCase()).filter(Boolean) : [];
    let isAllCheckedDefault = existingAkses.length === 0 && getRoleNorm(akun.Role) === 'SUPERADMIN';
    let wrap = document.getElementById('edit-ak-akses-wrap');
    wrap.innerHTML = AKUN_MENU_OPTIONS.map(m => {
        let checked = isAllCheckedDefault || existingAkses.includes(m.id.toLowerCase()) || (m.id === 'akun');
        return `<label class="flex items-center gap-1.5 cursor-pointer p-1.5 rounded-lg hover:bg-white transition"><input type="checkbox" class="cb-edit-akses w-3.5 h-3.5 text-blue-600" value="${m.id}" ${checked ? 'checked' : ''}> <span class="text-[11px] ${m.id === 'all_gudang' ? 'text-indigo-700 font-black' : 'text-slate-700 font-bold'}">${m.label}</span></label>`;
    }).join('');

    let notif = document.getElementById('edit-akun-notif');
    if (notif) notif.classList.add('hidden');
    let mod = document.getElementById('modal-edit-akun');
    if (mod) mod.classList.replace('hidden', 'flex');
}

function tutupModalEditAkun() {
    let mod = document.getElementById('modal-edit-akun');
    if (mod) mod.classList.replace('flex', 'hidden');
}

function pilihPresetAksesEdit(mode) {
    let cbs = document.querySelectorAll('.cb-edit-akses');
    const stokPreset = ['dashboard', 'stok', 'produk', 'penjualan', 'akun', 'all_gudang'];
    cbs.forEach(cb => {
        if (mode === 'all') cb.checked = true;
        else if (mode === 'all_stok') cb.checked = stokPreset.includes(cb.value);
    });
    if (mode === 'all_stok') {
        let roleSel = document.getElementById('edit-ak-role');
        let cabSel = document.getElementById('edit-ak-cabang');
        if (roleSel) roleSel.value = 'STAFF';
        if (cabSel) cabSel.value = 'SEMUA';
    }
}

async function simpanEditAkun() {
    if (!isSuperAdmin()) return showInlineNotif('error', 'Akses ditolak! Khusus SUPERADMIN.');
    let username = document.getElementById('edit-ak-old-user').value.trim();
    let existing = (state.data.akun || []).find(a => String(a.Username || '').trim().toLowerCase() === username.toLowerCase());
    if (!existing) return showInlineNotif('error', 'Akun tidak ditemukan!');

    let idK = document.getElementById('edit-ak-id').value.trim();
    let role = document.getElementById('edit-ak-role').value;
    let cabang = document.getElementById('edit-ak-cabang').value;
    let status = document.getElementById('edit-ak-status').value;
    let passBaru = document.getElementById('edit-ak-pass').value;
    let aksesArr = [];
    document.querySelectorAll('.cb-edit-akses:checked').forEach(cb => aksesArr.push(cb.value));
    if (!aksesArr.includes('akun')) aksesArr.push('akun');

    let isSelf = username.toLowerCase() === String(state.user || '').trim().toLowerCase();
    if (isSelf && status !== 'Aktif') {
        return showInlineNotif('error', 'Anda tidak dapat menonaktifkan akun Anda sendiri yang sedang login!');
    }
    if (isSelf && getRoleNorm(role) !== 'SUPERADMIN') {
        return showInlineNotif('error', 'Anda tidak dapat menurunkan role SUPERADMIN milik Anda sendiri!');
    }

    let btn = document.getElementById('btn-simpan-edit-akun');
    let notif = document.getElementById('edit-akun-notif');
    if (btn) { btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Menyimpan...'; btn.disabled = true; }

    let obj = {
        ID_Karyawan: idK,
        Username: existing.Username,
        Role: role,
        Status_Aktif: status,
        Cabang: cabang,
        Akses_Menu: aksesArr.join(',')
    };
    if (passBaru && passBaru.trim() !== '') {
        obj.Password = await sha256Hex(passBaru);
    } else if (existing.Password) {
        obj.Password = existing.Password;
    }

    let res = await requestAPIWithAuth('crudDataMaster', {
        modul: 'Akun',
        action: 'UPDATE',
        key: 'Username',
        id: existing.Username,
        obj: obj
    });

    if (res && res.status) {
        tutupModalEditAkun();
        showInlineNotif('success', `Akun '${existing.Username}' berhasil diperbarui!`);
        syncDataLiveBackground();
    } else {
        let msg = (res && res.msg) ? res.msg : 'Gagal memperbarui akun di server.';
        if (notif) {
            notif.innerText = msg;
            notif.className = 'text-xs font-bold p-3 rounded-xl border bg-rose-50 text-rose-600 border-rose-200 block';
        }
        showInlineNotif('error', msg);
    }
    if (btn) { btn.innerHTML = '<i class="fa-solid fa-floppy-disk"></i> Simpan Perubahan Akun'; btn.disabled = false; }
}

async function toggleStatusAkun(username) {
    if (!isSuperAdmin()) return showInlineNotif('error', 'Khusus SUPERADMIN!');
    let existing = (state.data.akun || []).find(a => String(a.Username || '').trim().toLowerCase() === String(username || '').trim().toLowerCase());
    if (!existing) return;
    if (existing.Username.toLowerCase() === String(state.user || '').trim().toLowerCase()) {
        return showInlineNotif('error', 'Tidak dapat menonaktifkan akun yang sedang login!');
    }
    let isAktif = String(existing.Status_Aktif || 'Aktif').trim().toLowerCase() === 'aktif';
    let nextStatus = isAktif ? 'Nonaktif' : 'Aktif';
    bukaModalConfirm(
        `${isAktif ? 'Nonaktifkan' : 'Aktifkan'} Akun`,
        `Yakin ingin mengubah status akun <b>${escapeHtml(existing.Username)}</b> menjadi <b>${nextStatus}</b>?`,
        'warning',
        async function() {
            showInlineNotif('info', `Mengubah status akun ${existing.Username}...`);
            let obj = {
                ID_Karyawan: existing.ID_Karyawan || '',
                Username: existing.Username,
                Role: existing.Role || 'STAFF',
                Status_Aktif: nextStatus,
                Cabang: existing.Cabang || 'Pusat',
                Akses_Menu: existing.Akses_Menu || ''
            };
            if (existing.Password) obj.Password = existing.Password;
            let res = await requestAPIWithAuth('crudDataMaster', {
                modul: 'Akun',
                action: 'UPDATE',
                key: 'Username',
                id: existing.Username,
                obj: obj
            });
            if (res && res.status) {
                showInlineNotif('success', `Status akun '${existing.Username}' diubah menjadi ${nextStatus}.`);
                syncDataLiveBackground();
            } else {
                showInlineNotif('error', (res && res.msg) ? res.msg : 'Gagal mengubah status akun!');
            }
        }
    );
}

function konfirmasiHapusAkun(username) {
    if (!isSuperAdmin()) return showInlineNotif('error', 'Khusus SUPERADMIN!');
    let existing = (state.data.akun || []).find(a => String(a.Username || '').trim().toLowerCase() === String(username || '').trim().toLowerCase());
    if (!existing) return showInlineNotif('error', 'Data akun tidak ditemukan!');
    if (existing.Username.toLowerCase() === String(state.user || '').trim().toLowerCase()) {
        return showInlineNotif('error', 'Anda tidak bisa menghapus akun Anda sendiri!');
    }
    let totalSuper = (state.data.akun || []).filter(a => getRoleNorm(a.Role) === 'SUPERADMIN').length;
    if (getRoleNorm(existing.Role) === 'SUPERADMIN' && totalSuper <= 1) {
        return showInlineNotif('error', 'Tidak dapat menghapus satu-satunya akun SUPERADMIN!');
    }
    bukaModalConfirm(
        'Hapus Akun Karyawan',
        `Yakin ingin menghapus permanen akun <b>${escapeHtml(existing.Username)}</b> (${escapeHtml(existing.Role)})? Tindakan ini tidak bisa dibatalkan.`,
        'hapus',
        function() { eksekusiHapusAkun(existing.Username); }
    );
}

async function eksekusiHapusAkun(username) {
    showInlineNotif('info', `Menghapus akun ${username}...`);
    let res = await requestAPIWithAuth('crudDataMaster', {
        modul: 'Akun',
        action: 'DELETE',
        key: 'Username',
        id: username,
        obj: {}
    });
    if (res && res.status) {
        showInlineNotif('success', `Akun '${username}' berhasil dihapus permanen!`);
        syncDataLiveBackground();
    } else {
        showInlineNotif('error', (res && res.msg) ? res.msg : 'Gagal menghapus akun di server!');
    }
}

async function buatAkunCepatRizkyAndy() {
    if (!isSuperAdmin()) return showInlineNotif('error', 'Khusus SUPERADMIN!');
    let btn = document.getElementById('btn-quick-rzk-andy');
    if (btn) {
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Membuat 2 ID...';
        btn.disabled = true;
    }
    let akunList = state.data.akun || [];
    let targets = [
        { ID_Karyawan: 'ID-RZK', Username: 'rizky', Password: 'rizky123', Role: 'STAFF', Status_Aktif: 'Aktif', Cabang: 'SEMUA', Akses_Menu: 'dashboard,stok,produk,penjualan,akun,all_gudang' },
        { ID_Karyawan: 'ID-AND', Username: 'andy', Password: 'andy123', Role: 'STAFF', Status_Aktif: 'Aktif', Cabang: 'SEMUA', Akses_Menu: 'dashboard,stok,produk,penjualan,akun,all_gudang' }
    ];
    let created = [];
    let errors = [];
    for (let acc of targets) {
        let exists = akunList.some(a => String(a.Username || '').trim().toLowerCase() === acc.Username);
        if (exists) continue;
        let res = await requestAPIWithAuth('simpanAkunBaru', acc);
        if (res && res.status) created.push(acc.Username);
        else errors.push(`${acc.Username}: ${(res && res.msg) ? res.msg : 'Gagal'}`);
    }
    if (created.length > 0) {
        showInlineNotif('success', `Berhasil membuat ID All Gudang (STAFF): ${created.join(' & ')}!`);
        syncDataLiveBackground();
    } else if (errors.length > 0) {
        showInlineNotif('error', 'Gagal membuat akun: ' + errors.join(', '));
    } else {
        showInlineNotif('info', 'Akun rizky & andy sudah terdaftar di sistem.');
    }
    if (btn) {
        btn.innerHTML = '<i class="fa-solid fa-user-plus"></i> 1-Klik Buat ID Rizky & Andy';
        btn.disabled = false;
    }
}
async function ubahPassProfile() { 
    let l = document.getElementById('pass-lama').value; 
    let b = document.getElementById('pass-baru').value; 
    if(!l || !b) return showInlineNotif('error', 'Isi Password Lama dan Baru!'); 
    showInlineNotif('info', 'Menyimpan password baru...');
    let res = await requestAPIWithAuth('gantiPassword', {user: state.user, lama: l, baru: b}); 
    if(res.status) { 
        showInlineNotif('success', 'Password berhasil diubah!'); 
        document.getElementById('pass-lama').value = ""; 
        document.getElementById('pass-baru').value = ""; 
    } else { 
        showInlineNotif('error', res.msg || 'Password lama salah!'); 
    } 
}
async function simpanKaryawanBaru() { 
    if (!isSuperAdmin()) return showInlineNotif('error', 'Akses ditolak! Hanya SUPERADMIN yang dapat menambah akun.');
    let idK = document.getElementById('ak-id').value.trim(); 
    let usr = document.getElementById('ak-user').value.trim(); 
    let psw = document.getElementById('ak-pass').value; 
    let rle = document.getElementById('ak-role').value; 
    let cbg = document.getElementById('ak-cabang').value; 
    let notif = document.getElementById('akun-inline-notif');
    if(!usr || !psw) { 
        notif.innerText="Username & Password Wajib Diisi!"; 
        notif.className="text-xs font-bold p-3 rounded-lg mb-4 bg-red-50 text-red-500 border border-red-100 block"; 
        return; 
    } 
    if ((state.data.akun || []).some(a => String(a.Username || '').trim().toLowerCase() === usr.toLowerCase())) {
        notif.innerText = `Username '${usr}' sudah terdaftar! Gunakan tombol Edit pada tabel untuk mengubah akun tersebut.`;
        notif.className = "text-xs font-bold p-3 rounded-lg mb-4 bg-red-50 text-red-500 border border-red-100 block";
        return;
    }
    let checkboxes = document.querySelectorAll('.cb-akses:checked');
    let aksesArr = [];
    checkboxes.forEach(cb => aksesArr.push(cb.value));
    if (!aksesArr.includes('akun')) aksesArr.push('akun');
    let aksesStr = aksesArr.join(',');
    let btn = document.getElementById('btn-submit-akun');
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-2"></i> Memproses...'; 
    btn.disabled = true;
    let res = await requestAPIWithAuth('simpanAkunBaru', { Username: usr, Password: psw, Role: rle, Status_Aktif: 'Aktif', ID_Karyawan: idK, Cabang: cbg, Akses_Menu: aksesStr }); 
    if(res && res.status) { 
        document.getElementById('ak-id').value = '';
        document.getElementById('ak-user').value = '';
        document.getElementById('ak-pass').value = '';
        notif.classList.add('hidden');
        showInlineNotif('success', res.msg || 'Akun karyawan baru berhasil ditambahkan!'); 
        syncDataLiveBackground(); 
    } else { 
        notif.innerText = (res && res.msg) ? res.msg : 'Gagal menyimpan akun baru!'; 
        notif.className="text-xs font-bold p-3 rounded-lg mb-4 bg-red-50 text-red-500 border border-red-100 block"; 
    } 
    btn.innerHTML = '<i class="fa-solid fa-user-plus mr-2"></i> Tambah Akun'; 
    btn.disabled = false;
}
