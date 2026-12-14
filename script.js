(() => {
  'use strict';

  const CONFIG = {
    API_URL: 'https://script.google.com/macros/s/AKfycbwiWoLsxOemc1dtwOwsn5YdPdU11Mp8YZMjFjRKh0ms1eNlkIFSUyzc9y-zkhiCxyUq/exec',
    AUTH_USER: 'almox',
    AUTH_PASS: '2026',
    AUTH_STORAGE_KEY: 'catalogo_almox_logged_in_v1',
    BATCH_SIZE: 50,
    MAX_IMAGE_DIMENSION: 1080,
    IMAGE_JPEG_QUALITY: 0.78,
    MAX_PDF_BYTES: 12 * 1024 * 1024, // 12 MB
    STORAGE_CACHE_KEY: 'catalogo_estoque_api_cache_v35',
    INV_BASE_CACHE_KEY: 'catalogo_inventario_base_saldo_v2',
    INV_CACHE_KEY: 'catalogo_inventario_lancamentos_v1',
    INV_REGISTRO_KEY: 'catalogo_inventario_registro_v1',
    INV_POLL_MS: 3000,
    THEME_STORAGE_KEY: 'catalogo_estoque_theme',
    SCROLL_STEP: 260
  };

  const state = {
    allItems: [],
    filteredItems: [],
    displayedCount: 0,
    families: [],
    units: [],
    selectedFamily: 'TODOS',
    searchQuery: '',
    currentTheme: 'light',
    isLoading: false,
    isAuthenticated: localStorage.getItem(CONFIG.AUTH_STORAGE_KEY) === 'true',
    activeView: 'catalog', // 'catalog' | 'inventory'
    invSubView: 'entry',   // 'entry' | 'panel'
    invSelectedCount: 1,
    saldoItemsRaw: [],
    inventoryItems: [],
    invLancamentos: [],
    invPanelFilter: 'CONTADOS',
    invPanelLimit: 300,
    invPanelSearch: '',
    invSortCol: 'difValor',
    invSortDir: 'asc',
    invRev: '',
    invLastSyncText: ''
  };

  let acaoDeCameraPendente = null;
  let itemParaExcluir = null;
  let cardParaExcluir = null;
  let itemParaEditarLocal = null;
  let cardParaEditarLocal = null;
  let itemParaEditarFamilia = null;
  let cardParaEditarFamilia = null;
  let itemParaEditarUnidade = null;
  let cardParaEditarUnidade = null;
  let itemParaExcluirDefinitivo = null;
  let itemFdsAtual = null;
  let cardFdsAtual = null;
  let deferredInstallPrompt = null;
  let novaFotoBase64 = '';
  let lastCollectorScanTs = 0;
  let lastInvScanTs = 0;
  let invPollTimer = null;
  let invSyncInFlight = false;
  const pendingInvAdds = new Map();
  const pendingInvDeletes = new Set();

  const DOM = {
    html: document.documentElement,
    searchInput: document.getElementById('search-input'),
    searchClearBtn: document.getElementById('search-clear-btn'),
    btnSyncApi: document.getElementById('btn-sync-api'),
    btnAuthToggle: document.getElementById('btn-auth-toggle'),
    btnInstallApp: document.getElementById('btn-install-app'),
    bottomNavDock: document.getElementById('bottom-nav-dock'),
    navBtnHome: document.getElementById('nav-btn-home'),
    navBtnAdd: document.getElementById('nav-btn-add'),
    navBtnInventory: document.getElementById('nav-btn-inventory'),
    navBtnCollector: document.getElementById('nav-btn-collector'),
    catalogView: document.getElementById('catalog-view'),
    inventoryView: document.getElementById('inventory-view'),
    collectorView: document.getElementById('collector-view'),
    themeToggleBtn: document.getElementById('theme-toggle-btn'),
    themeIcon: document.getElementById('theme-icon'),
    itemsCounter: document.getElementById('items-counter'),
    filterCategories: document.getElementById('filter-categories'),
    btnScrollLeft: document.getElementById('btn-scroll-left'),
    btnScrollRight: document.getElementById('btn-scroll-right'),
    productsGrid: document.getElementById('products-grid'),
    scrollSentinel: document.getElementById('infinite-scroll-sentinel'),
    loadingState: document.getElementById('loading-state'),
    emptyState: document.getElementById('empty-state'),
    toast: document.getElementById('toast-notification')
  };

  function normalizeString(str) {
    return str ? String(str).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim() : '';
  }

  // Verifica se a família do item pertence às 5 famílias elegíveis para FDS:
  // INFLAMÁVEL / INFLAMÁVEIS, COLAS, ADESIVOS, TINTAS e LUBRIFICANTES
  function isFdsEligibleFamily(familia) {
    const f = normalizeString(familia);
    return (
      f.includes('inflamav') ||
      f === 'cola' ||
      f === 'colas' ||
      f.startsWith('cola ') ||
      f.startsWith('colas ') ||
      f === 'adesivo' ||
      f === 'adesivos' ||
      f.startsWith('adesivo') ||
      f === 'tinta' ||
      f === 'tintas' ||
      f.startsWith('tinta') ||
      f === 'lubrificante' ||
      f === 'lubrificantes' ||
      f.startsWith('lubrificante')
    );
  }

  function showToast(msg, dur = 3200) {
    DOM.toast.textContent = msg;
    DOM.toast.classList.add('show');
    clearTimeout(DOM.toast._t);
    DOM.toast._t = setTimeout(() => DOM.toast.classList.remove('show'), dur);
  }

  function escapeHtml(str) {
    return str ? String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') : '';
  }

  function parseSaldoValue(val) {
    if (val === null || val === undefined || val === '') return null;
    if (typeof val === 'number') return Number.isFinite(val) ? val : null;
    let s = String(val).trim().replace(/\s+/g, '');
    if (!s) return null;
    if (s.includes(',') && s.includes('.')) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else if (s.includes(',')) {
      s = s.replace(',', '.');
    }
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  function formatSaldoBR(val) {
    if (val === null || val === undefined || !Number.isFinite(val)) return '—';
    return val.toLocaleString('pt-BR', { maximumFractionDigits: 4 });
  }

  function formatCurrencyBR(val) {
    if (val === null || val === undefined || !Number.isFinite(val)) return '—';
    const abs = Math.abs(val).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (val > 0) return `+R$ ${abs}`;
    if (val < 0) return `-R$ ${abs}`;
    return `R$ ${abs}`;
  }

  function formatDiffQtyBR(val) {
    if (val === null || val === undefined || !Number.isFinite(val)) return '—';
    const abs = Math.abs(val).toLocaleString('pt-BR', { maximumFractionDigits: 4 });
    if (val > 0) return `+${abs}`;
    if (val < 0) return `-${abs}`;
    return '0';
  }

  function saveInventoryCache() {
    try {
      localStorage.setItem(CONFIG.INV_CACHE_KEY, JSON.stringify(state.invLancamentos));
    } catch (e) {
      console.warn('Não foi possível salvar cache do inventário:', e);
    }
  }

  function saveInventoryBaseCache() {
    try {
      localStorage.setItem(CONFIG.INV_BASE_CACHE_KEY, JSON.stringify(state.saldoItemsRaw));
    } catch (e) {
      console.warn('Cache da base SALDO ATUAL excedeu o limite local (seguindo em memória):', e);
    }
  }

  function saveLocalCache() {
    try {
      const rawToSave = state.allItems.map(i => ({
        codigo: i.codigo,
        familia: i.familia,
        descricao: i.descricao,
        unidade: i.unidade,
        localizacao: i.localizacao,
        foto: (i.foto && i.foto.startsWith('data:')) ? '' : i.foto,
        foto2: (i.foto2 && i.foto2.startsWith('data:')) ? '' : i.foto2,
        fds: i.fds || '',
        saldo: i.saldo !== undefined ? i.saldo : null,
        valor: i.valor !== undefined ? i.valor : null
      }));
      localStorage.setItem(CONFIG.STORAGE_CACHE_KEY, JSON.stringify(rawToSave));
    } catch (e) {
      console.warn('Não foi possível atualizar o cache local:', e);
    }
  }

  // COMPRESSÃO RÁPIDA DE IMAGEM EM JPEG OTIMIZADO
  function compressImageFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Falha ao ler arquivo de imagem.'));
      reader.onload = (e) => {
        const img = new Image();
        img.onerror = () => reject(new Error('Imagem inválida ou corrompida.'));
        img.onload = () => {
          let w = img.width;
          let h = img.height;
          if (w > h && w > CONFIG.MAX_IMAGE_DIMENSION) {
            h = Math.round((h * CONFIG.MAX_IMAGE_DIMENSION) / w);
            w = CONFIG.MAX_IMAGE_DIMENSION;
          } else if (h > CONFIG.MAX_IMAGE_DIMENSION) {
            w = Math.round((w * CONFIG.MAX_IMAGE_DIMENSION) / h);
            h = CONFIG.MAX_IMAGE_DIMENSION;
          }
          const cvs = document.createElement('canvas');
          cvs.width = w;
          cvs.height = h;
          const ctx = cvs.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const b64 = cvs.toDataURL('image/jpeg', CONFIG.IMAGE_JPEG_QUALITY);
          resolve({ b64, width: w, height: h });
        };
        img.src = e.target.result;
      };
      reader.readAsDataURL(file);
    });
  }

  // LEITURA DE ARQUIVO PDF EM BASE64
  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Falha ao ler o arquivo PDF.'));
      reader.onload = (e) => resolve(e.target.result);
      reader.readAsDataURL(file);
    });
  }

  // INSTALAÇÃO PWA (BOTÃO VERDE NO TOPO)
  function initPwaInstall() {
    const btnInstall = DOM.btnInstallApp;
    if (!btnInstall) return;

    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    if (isStandalone) {
      btnInstall.style.display = 'none';
      return;
    }

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      btnInstall.style.display = 'inline-flex';
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      btnInstall.style.display = 'none';
      showToast('✅ Aplicativo instalado na tela inicial!');
    });

    btnInstall.addEventListener('click', async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        const { outcome } = await deferredInstallPrompt.userChoice;
        if (outcome === 'accepted') {
          deferredInstallPrompt = null;
          btnInstall.style.display = 'none';
          showToast('📲 Instalando Catálogo Cilex...');
        }
      } else {
        document.getElementById('installHelpModal').classList.add('active');
      }
    });
  }

  // CONTROLE DE LOGIN / LOGOUT E VISIBILIDADE DO BOTÃO FLUTUANTE
  function updateAuthButtonUI() {
    if (DOM.btnAuthToggle) {
      if (state.isAuthenticated) {
        DOM.btnAuthToggle.innerHTML = '🔓 Sair (almox)';
        DOM.btnAuthToggle.classList.add('logged-in');
        DOM.btnAuthToggle.title = 'Clique para sair do modo de edição';
      } else {
        DOM.btnAuthToggle.innerHTML = '🔒 Entrar';
        DOM.btnAuthToggle.classList.remove('logged-in');
        DOM.btnAuthToggle.title = 'Fazer login para cadastrar itens, editar fotos, FDS, famílias e localizações';
      }
    }
    if (DOM.bottomNavDock) {
      DOM.bottomNavDock.style.display = state.isAuthenticated ? 'inline-flex' : 'none';
    }
    if (!state.isAuthenticated && state.activeView !== 'catalog') {
      switchMainView('catalog');
    }
  }

  function initAuth() {
    updateAuthButtonUI();

    DOM.btnAuthToggle.addEventListener('click', () => {
      if (state.isAuthenticated) {
        if (confirm('Deseja sair do modo de edição do Almoxarifado?')) {
          state.isAuthenticated = false;
          localStorage.removeItem(CONFIG.AUTH_STORAGE_KEY);
          updateAuthButtonUI();
          applyFilters();
          showToast('🔒 Você saiu do modo de edição.');
        }
      } else {
        document.getElementById('loginErrorMsg').style.display = 'none';
        document.getElementById('loginUser').value = '';
        document.getElementById('loginPass').value = '';
        document.getElementById('loginModal').classList.add('active');
        setTimeout(() => document.getElementById('loginUser').focus(), 100);
      }
    });

    document.getElementById('btnCancelLogin').addEventListener('click', () => {
      document.getElementById('loginModal').classList.remove('active');
    });

    document.getElementById('loginForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const user = document.getElementById('loginUser').value.trim().toLowerCase();
      const pass = document.getElementById('loginPass').value.trim();

      if (user === CONFIG.AUTH_USER && pass === CONFIG.AUTH_PASS) {
        state.isAuthenticated = true;
        localStorage.setItem(CONFIG.AUTH_STORAGE_KEY, 'true');
        document.getElementById('loginModal').classList.remove('active');
        updateAuthButtonUI();
        applyFilters();
        showToast('✅ Login realizado! Modo de edição liberado.');
      } else {
        document.getElementById('loginErrorMsg').style.display = 'block';
      }
    });
  }

  // ATALHO DE TECLADO "/" PARA BUSCA
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA' && document.activeElement.tagName !== 'SELECT') {
      e.preventDefault();
      DOM.searchInput.focus();
    }
  });

  // SCROLL DO HEADER
  let lastScrollY = window.scrollY;
  let scrollLocked = false;

  window.addEventListener('scroll', () => {
    if (scrollLocked) return;
    const currentScrollY = window.scrollY;
    const diff = currentScrollY - lastScrollY;

    if (Math.abs(diff) > 8) {
      if (currentScrollY > 40 && diff > 0) {
        document.body.classList.add('scrolled-down');
        scrollLocked = true;
        setTimeout(() => { scrollLocked = false; }, 300);
      } else if (diff < 0 || currentScrollY <= 15) {
        document.body.classList.remove('scrolled-down');
        scrollLocked = true;
        setTimeout(() => { scrollLocked = false; }, 300);
      }
      lastScrollY = currentScrollY;
    }
  }, { passive: true });

  // TEMA CLARO / ESCURO
  function initTheme() {
    const saved = localStorage.getItem(CONFIG.THEME_STORAGE_KEY);
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    applyTheme(saved ? saved : (prefersDark ? 'dark' : 'light'));
    DOM.themeToggleBtn.addEventListener('click', () => applyTheme(state.currentTheme === 'dark' ? 'light' : 'dark'));
  }

  function applyTheme(theme) {
    state.currentTheme = theme;
    if (theme === 'dark') {
      DOM.html.setAttribute('data-theme', 'dark');
      DOM.html.classList.add('dark-mode');
      DOM.themeIcon.textContent = '☀️';
    } else {
      DOM.html.removeAttribute('data-theme');
      DOM.html.classList.remove('dark-mode');
      DOM.themeIcon.textContent = '🌙';
    }
    localStorage.setItem(CONFIG.THEME_STORAGE_KEY, theme);
  }

  function showLoading(show) {
    DOM.loadingState.style.display = show ? 'block' : 'none';
    if (show) {
      DOM.productsGrid.style.display = 'none';
      DOM.emptyState.style.display = 'none';
    } else {
      DOM.productsGrid.style.display = 'grid';
    }
  }

  async function fetchCatalogFromApi(forceRefresh = false) {
    let hasCache = false;
    if (!forceRefresh) {
      try {
        const cachedInv = localStorage.getItem(CONFIG.INV_CACHE_KEY);
        if (cachedInv) {
          const parsedInv = JSON.parse(cachedInv);
          if (Array.isArray(parsedInv)) state.invLancamentos = parsedInv;
        }
      } catch (e) {}

      try {
        const cachedBase = localStorage.getItem(CONFIG.INV_BASE_CACHE_KEY);
        if (cachedBase) {
          const parsedBase = JSON.parse(cachedBase);
          if (Array.isArray(parsedBase)) state.saldoItemsRaw = parsedBase;
        }
      } catch (e) {}

      try {
        const cached = localStorage.getItem(CONFIG.STORAGE_CACHE_KEY);
        if (cached) {
          processRawItems(JSON.parse(cached));
          showLoading(false);
          hasCache = true;
        }
      } catch (e) {}
    }
    if (!hasCache || forceRefresh) showLoading(true);

    try {
      const nocacheParam = forceRefresh ? '&nocache=1' : '';
      const res = await fetch(`${CONFIG.API_URL}?modo=completo&t=${Date.now()}${nocacheParam}`, { cache: 'no-store' });
      if (res.ok) {
        const payload = await res.json();
        let itemsArr = null;
        if (Array.isArray(payload)) {
          itemsArr = payload;
        } else if (payload && Array.isArray(payload.itens)) {
          itemsArr = payload.itens;
          if (Array.isArray(payload.itensSaldo)) {
            state.saldoItemsRaw = payload.itensSaldo;
            saveInventoryBaseCache();
          }
          if (payload.invRev) {
            state.invRev = String(payload.invRev);
          }
          if (Array.isArray(payload.lancamentos)) {
            state.invLancamentos = mergeServerLancamentos(payload.lancamentos.map(normalizeLancamento));
            saveInventoryCache();
            updateLiveSyncBadge();
          }
        }
        if (itemsArr && itemsArr.length) {
          localStorage.setItem(CONFIG.STORAGE_CACHE_KEY, JSON.stringify(itemsArr));
          processRawItems(itemsArr);
        } else {
          rebuildInventoryItems();
        }
        if (state.activeView === 'inventory') {
          renderInventoryAll();
        } else if (state.activeView === 'collector') {
          updateCollectorPreview(false);
        }
      }
    } catch (e) {
      console.warn('Conexão instável. Mantendo dados locais.');
    } finally {
      showLoading(false);
    }
  }

  DOM.btnSyncApi.onclick = () => {
    showToast('🔄 Atualizando dados do catálogo e inventário...');
    localStorage.removeItem(CONFIG.STORAGE_CACHE_KEY);
    localStorage.removeItem(CONFIG.INV_BASE_CACHE_KEY);
    fetchCatalogFromApi(true);
  };

  function processRawItems(raw) {
    state.allItems = raw.map((i, idx) => ({
      id: idx,
      codigo: String(i.codigo || i.CÓDIGO || '').trim(),
      familia: String(i.familia || 'GERAL').trim(),
      descricao: String(i.descricao || '').trim(),
      unidade: String(i.unidade || 'UN').trim(),
      localizacao: String(i.localizacao || '-').trim(),
      foto: String(i.foto || '').trim(),
      foto2: String(i.foto2 || '').trim(),
      fds: String(i.fds || '').trim(),
      saldo: parseSaldoValue(i.saldo),
      valor: parseSaldoValue(i.valor),
      searchIndex: normalizeString(`${i.codigo} ${i.descricao} ${i.familia} ${i.localizacao}`)
    })).filter(i => i.codigo || i.descricao);

    extractFamiliesAndUnits();
    rebuildInventoryItems();
    renderCategories();
    applyFilters();
  }

  function extractFamiliesAndUnits() {
    const famSet = new Set();
    const unSet = new Set();
    state.allItems.forEach(i => {
      if (i.familia) famSet.add(i.familia);
      if (i.unidade) unSet.add(i.unidade);
    });
    state.families = Array.from(famSet).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    state.units = Array.from(unSet).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }

  function updateCarouselArrows() {
    const scrollLeft = DOM.filterCategories.scrollLeft;
    const maxScroll = Math.max(0, DOM.filterCategories.scrollWidth - DOM.filterCategories.clientWidth);
    if (scrollLeft <= 2) { DOM.btnScrollLeft.style.opacity = '0'; DOM.btnScrollLeft.style.pointerEvents = 'none'; } 
    else { DOM.btnScrollLeft.style.opacity = '1'; DOM.btnScrollLeft.style.pointerEvents = 'auto'; }
    if (scrollLeft >= maxScroll - 2) { DOM.btnScrollRight.style.opacity = '0'; DOM.btnScrollRight.style.pointerEvents = 'none'; } 
    else { DOM.btnScrollRight.style.opacity = '1'; DOM.btnScrollRight.style.pointerEvents = 'auto'; }
  }
  DOM.filterCategories.addEventListener('scroll', updateCarouselArrows);
  window.addEventListener('resize', updateCarouselArrows);

  function renderCategories() {
    DOM.filterCategories.innerHTML = '';
    const btnTodos = document.createElement('button');
    btnTodos.className = `filter-btn ${state.selectedFamily === 'TODOS' ? 'active' : ''}`;
    btnTodos.textContent = 'TODOS';
    btnTodos.onclick = () => { state.selectedFamily = 'TODOS'; renderCategories(); applyFilters(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
    DOM.filterCategories.appendChild(btnTodos);

    state.families.forEach(f => {
      const b = document.createElement('button');
      b.className = `filter-btn ${state.selectedFamily === f ? 'active' : ''}`;
      b.textContent = f;
      b.dataset.family = f;
      b.onclick = () => { state.selectedFamily = f; renderCategories(); applyFilters(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
      DOM.filterCategories.appendChild(b);
    });
    setTimeout(updateCarouselArrows, 100);
  }

  DOM.btnScrollLeft.onclick = () => DOM.filterCategories.scrollBy({ left: -CONFIG.SCROLL_STEP, behavior: 'smooth' });
  DOM.btnScrollRight.onclick = () => DOM.filterCategories.scrollBy({ left: CONFIG.SCROLL_STEP, behavior: 'smooth' });

  let searchTimeout;
  DOM.searchInput.addEventListener('input', (e) => {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
      state.searchQuery = e.target.value;
      DOM.searchClearBtn.style.display = state.searchQuery ? 'block' : 'none';
      applyFilters();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }, 150);
  });
  DOM.searchClearBtn.onclick = () => {
    DOM.searchInput.value = '';
    state.searchQuery = '';
    DOM.searchClearBtn.style.display = 'none';
    applyFilters();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  function applyFilters() {
    const terms = state.searchQuery.trim().split(/\s+/).filter(Boolean).map(normalizeString);
    state.filteredItems = state.allItems.filter(i => {
      if (state.selectedFamily !== 'TODOS' && i.familia !== state.selectedFamily) return false;
      if (terms.length > 0 && !terms.every(t => i.searchIndex.includes(t))) return false;
      return true;
    });
    state.displayedCount = 0;
    DOM.productsGrid.innerHTML = '';
    if (state.filteredItems.length === 0) {
      DOM.emptyState.style.display = 'block';
      DOM.scrollSentinel.style.display = 'none';
    } else {
      DOM.emptyState.style.display = 'none';
      renderBatch();
    }
    updateCounter();
  }

  function renderBatch() {
    const max = Math.min(state.displayedCount + CONFIG.BATCH_SIZE, state.filteredItems.length);
    if (state.displayedCount >= max) return;
    const frag = document.createDocumentFragment();
    for (let i = state.displayedCount; i < max; i++) {
      frag.appendChild(createCard(state.filteredItems[i]));
    }
    DOM.productsGrid.appendChild(frag);
    state.displayedCount = max;
    DOM.scrollSentinel.style.display = max < state.filteredItems.length ? 'block' : 'none';
    updateCounter();
  }

  DOM.scrollSentinel.onclick = renderBatch;
  new IntersectionObserver((e) => { if (e[0].isIntersecting) renderBatch(); }, { rootMargin: '300px' }).observe(DOM.scrollSentinel);

  function updateCounter() {
    DOM.itemsCounter.innerHTML = `<span class="counter-num">${state.displayedCount}</span> / ${state.filteredItems.length}`;
  }

  // CRIAÇÃO DO CARD (FAMÍLIA CLICÁVEL LOGADO + FDS PARA 5 FAMÍLIAS)
  function createCard(item) {
    const card = document.createElement('article');
    card.className = 'product-card';
    card.dataset.codigo = item.codigo;

    const hasPhoto1 = Boolean(item.foto);
    const hasPhoto2 = Boolean(item.foto2);

    card.dataset.hasPhoto1 = hasPhoto1 ? 'true' : 'false';
    card.dataset.hasPhoto2 = hasPhoto2 ? 'true' : 'false';

    const familyBadgeHtml = state.isAuthenticated
      ? `<button type="button" class="badge badge-family badge-family-editable" title="Clique para alterar a família"><span class="family-text">${escapeHtml(item.familia)}</span> <span class="family-edit-icon">✏️</span></button>`
      : `<span class="badge badge-family"><span class="family-text">${escapeHtml(item.familia)}</span></span>`;

    const unitBadgeHtml = state.isAuthenticated
      ? `<button type="button" class="badge badge-um badge-um-editable" title="Clique para alterar a unidade de medida"><span class="um-text">${escapeHtml(item.unidade)}</span> <span class="um-edit-icon">✏️</span></button>`
      : `<span class="badge badge-um"><span class="um-text">${escapeHtml(item.unidade)}</span></span>`;

    card.innerHTML = `
      <div class="card-media-wrapper" title="Deslize para os lados para alternar fotos">
        <div class="card-image-container container-1">
          <div class="image-placeholder ph-1"><div class="spinner-small"></div></div>
          <img class="card-image img-1" ${hasPhoto1 ? `src="${item.foto}"` : ''} loading="lazy" alt="${escapeHtml(item.descricao)}" style="opacity: 0;">
        </div>
        
        <div class="card-image-container container-2" style="display: none;">
          <div class="image-placeholder ph-2" style="display:none;"><div class="spinner-small"></div></div>
          <img class="card-image img-2" ${hasPhoto2 ? `src="${item.foto2}"` : ''} loading="lazy" alt="${escapeHtml(item.descricao)} (Detalhe)" style="display: none; opacity: 0;">
        </div>
        
        <div class="photo-dots" style="display:none; position:absolute; bottom:8px; left:50%; transform:translateX(-50%); gap:6px; z-index:10;">
          <div class="dot dot-1" style="width:8px; height:8px; border-radius:50%; background:#ffffff; box-shadow:0 0 4px rgba(0,0,0,0.6);"></div>
          <div class="dot dot-2" style="width:8px; height:8px; border-radius:50%; background:rgba(255,255,255,0.4); box-shadow:0 0 4px rgba(0,0,0,0.6);"></div>
        </div>
      </div>
      
      <div class="card-body">
        <div class="card-badges">
          ${familyBadgeHtml}
          ${unitBadgeHtml}
          <span class="fds-slot"></span>
        </div>
        <h3 class="card-title-desc" title="${escapeHtml(item.descricao)}">${escapeHtml(item.descricao)}</h3>
        <div class="card-metadata">
          <div class="meta-box meta-box-codigo">Cód: ${escapeHtml(item.codigo)}</div>
          <div class="meta-box meta-box-local">
            <span>📍 <span class="local-text">${escapeHtml(item.localizacao)}</span></span>
            ${state.isAuthenticated ? `<button type="button" class="btn-edit-local" title="Editar Localização">✏️</button>` : ''}
          </div>
          ${state.isAuthenticated ? (() => {
            const hasSaldo = item.saldo !== null && item.saldo !== undefined && Number.isFinite(item.saldo);
            const saldoClass = !hasSaldo ? 'saldo-nd' : (item.saldo <= 0 ? 'saldo-zero' : '');
            const saldoTexto = hasSaldo ? formatSaldoBR(item.saldo) : '—';
            const saldoTitle = hasSaldo
              ? `Saldo físico total (aba SALDO ATUAL): ${saldoTexto} ${item.unidade}`
              : 'Item não localizado na aba SALDO ATUAL';
            return `<div class="meta-box meta-box-saldo ${saldoClass}" title="${escapeHtml(saldoTitle)}">📦 Saldo: <span class="saldo-text">${escapeHtml(saldoTexto)}</span></div>`;
          })() : ''}
        </div>
        
        <div class="card-actions-container"></div>
      </div>
    `;

    const img1 = card.querySelector('.img-1');
    const img2 = card.querySelector('.img-2');
    const ph1 = card.querySelector('.ph-1');
    const container1 = card.querySelector('.container-1');
    const container2 = card.querySelector('.container-2');
    const wrapper = card.querySelector('.card-media-wrapper');
    const dots = card.querySelector('.photo-dots');
    const dot1 = card.querySelector('.dot-1');
    const dot2 = card.querySelector('.dot-2');
    const containerBtn = card.querySelector('.card-actions-container');
    const fdsSlot = card.querySelector('.fds-slot');
    const btnEditLocal = card.querySelector('.btn-edit-local');
    const btnEditFamily = card.querySelector('.badge-family-editable');

    if (btnEditLocal) {
      btnEditLocal.onclick = (e) => {
        e.stopPropagation();
        abrirModalEditarLocal(item, card);
      };
    }

    if (btnEditFamily) {
      btnEditFamily.onclick = (e) => {
        e.stopPropagation();
        abrirModalEditarFamilia(item, card);
      };
    }

    const btnEditUnit = card.querySelector('.badge-um-editable');
    if (btnEditUnit) {
      btnEditUnit.onclick = (e) => {
        e.stopPropagation();
        abrirModalEditarUnidade(item, card);
      };
    }

    // RENDERIZAÇÃO DO BOTÃO FDS (INFLAMÁVEL, COLAS, ADESIVOS, TINTAS E LUBRIFICANTES)
    card.updateFdsUI = function (isUploading = false) {
      if (!fdsSlot) return;
      if (!isFdsEligibleFamily(item.familia)) {
        fdsSlot.innerHTML = '';
        return;
      }

      const hasFds = Boolean(item.fds);

      if (isUploading) {
        fdsSlot.innerHTML = `<button type="button" class="badge-fds has-fds" disabled>⏳ FDS...</button>`;
        return;
      }

      if (hasFds) {
        fdsSlot.innerHTML = `
          <button type="button" class="badge-fds has-fds" title="${state.isAuthenticated ? 'Abrir, alterar ou excluir PDF da FDS' : 'Abrir Ficha com Dados de Segurança (FDS)'}">
            📄 FDS
          </button>
        `;
        const btnFds = fdsSlot.querySelector('.badge-fds');
        btnFds.onclick = (e) => {
          e.stopPropagation();
          if (state.isAuthenticated) {
            abrirModalGerenciarFds(item, card);
          } else {
            window.open(item.fds, '_blank', 'noopener,noreferrer');
          }
        };
      } else if (state.isAuthenticated) {
        fdsSlot.innerHTML = `
          <button type="button" class="badge-fds add-fds" title="Adicionar PDF da FDS">
            + FDS
          </button>
        `;
        const btnAddFds = fdsSlot.querySelector('.badge-fds');
        btnAddFds.onclick = (e) => {
          e.stopPropagation();
          selecionarEEnviarFds(item, card);
        };
      } else {
        fdsSlot.innerHTML = '';
      }
    };

    card.updateVisibility = function () {
      const h1 = card.dataset.hasPhoto1 === 'true';
      const h2 = card.dataset.hasPhoto2 === 'true';

      if (h1 && h2) {
        dots.style.display = 'flex';
        container1.style.display = 'flex';
        container2.style.display = 'flex';
        ph1.style.display = 'none';
        img1.style.display = 'block';
        img2.style.display = 'block';
      } else if (h1 && !h2) {
        dots.style.display = 'none';
        container1.style.display = 'flex';
        container2.style.display = 'none';
        ph1.style.display = 'none';
        img1.style.display = 'block';
      } else if (!h1 && h2) {
        dots.style.display = 'none';
        container1.style.display = 'none';
        container2.style.display = 'flex';
        img2.style.display = 'block';
        img2.style.opacity = '1';
      } else {
        dots.style.display = 'none';
        container1.style.display = 'flex';
        container2.style.display = 'none';
        img1.style.display = 'none';
        img2.style.display = 'none';
        ph1.style.display = 'flex';
        ph1.innerHTML = `<div style="display:flex; flex-direction:column; align-items:center; gap:8px; color:var(--text-muted);"><svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg><span style="font-size: 0.8rem; font-weight: 600;">Sem foto</span></div>`;
      }

      card.updateFdsUI(false);

      if (!state.isAuthenticated) {
        containerBtn.style.display = 'none';
        containerBtn.innerHTML = '';
        return;
      }

      containerBtn.style.display = 'flex';

      if (!h1 && !h2) {
        containerBtn.innerHTML = `
          <button type="button" class="whatsapp-action-btn btn-p1">📸 Adicionar foto 1</button>
          <div class="card-delete-row">
            <button type="button" class="btn-excluir-item btn-del-item">❌ Excluir item</button>
          </div>
        `;
      } else if (h1 && !h2) {
        containerBtn.innerHTML = `
          <button type="button" class="btn-alterar-azul btn-p1">📷 Alterar foto 1</button>
          <button type="button" class="whatsapp-action-btn btn-p2">📸 Adicionar foto 2</button>
          <div class="card-delete-row">
            <button type="button" class="btn-excluir btn-del">🗑️ Excluir foto</button>
            <button type="button" class="btn-excluir-item btn-del-item">❌ Excluir item</button>
          </div>
        `;
      } else if (!h1 && h2) {
        containerBtn.innerHTML = `
          <button type="button" class="whatsapp-action-btn btn-p1">📸 Adicionar foto 1</button>
          <button type="button" class="btn-alterar-azul btn-p2">📷 Alterar foto 2</button>
          <div class="card-delete-row">
            <button type="button" class="btn-excluir btn-del">🗑️ Excluir foto</button>
            <button type="button" class="btn-excluir-item btn-del-item">❌ Excluir item</button>
          </div>
        `;
      } else {
        containerBtn.innerHTML = `
          <button type="button" class="btn-alterar-azul btn-p1">📷 Alterar foto 1</button>
          <button type="button" class="btn-alterar-azul btn-p2">📷 Alterar foto 2</button>
          <div class="card-delete-row">
            <button type="button" class="btn-excluir btn-del">🗑️ Excluir foto</button>
            <button type="button" class="btn-excluir-item btn-del-item">❌ Excluir item</button>
          </div>
        `;
      }

      const b1 = containerBtn.querySelector('.btn-p1');
      if (b1) b1.onclick = (e) => { e.stopPropagation(); handleUpload(item, card, b1, 1); };

      const b2 = containerBtn.querySelector('.btn-p2');
      if (b2) b2.onclick = (e) => { e.stopPropagation(); handleUpload(item, card, b2, 2); };

      const bDel = containerBtn.querySelector('.btn-del');
      if (bDel) bDel.onclick = (e) => { e.stopPropagation(); abrirModalExcluirFoto(item, card); };

      const bDelItem = containerBtn.querySelector('.btn-del-item');
      if (bDelItem) bDelItem.onclick = (e) => { e.stopPropagation(); abrirModalExcluirItem(item); };
    };

    wrapper.addEventListener('scroll', () => {
      if (card.dataset.hasPhoto1 === 'true' && card.dataset.hasPhoto2 === 'true') {
        const scrollLeft = wrapper.scrollLeft;
        const width = wrapper.clientWidth;
        if (scrollLeft > width / 2) {
          dot1.style.background = 'rgba(255,255,255,0.4)';
          dot2.style.background = '#ffffff';
        } else {
          dot1.style.background = '#ffffff';
          dot2.style.background = 'rgba(255,255,255,0.4)';
        }
      }
    });

    wrapper.onclick = () => {
      if (card.dataset.hasPhoto1 === 'true' && card.dataset.hasPhoto2 === 'true') {
        if (wrapper.scrollLeft < wrapper.clientWidth / 2) {
          wrapper.scrollTo({ left: wrapper.clientWidth, behavior: 'smooth' });
        } else {
          wrapper.scrollTo({ left: 0, behavior: 'smooth' });
        }
      }
    };

    img1.onload = () => {
      if (img1.dataset.deleted === 'true') return;
      img1.style.opacity = '1';
      img1.style.display = 'block';
      card.dataset.hasPhoto1 = 'true';

      if (img1.naturalHeight > img1.naturalWidth) {
        card.classList.add('card-vertical');
      } else {
        card.classList.remove('card-vertical');
      }
      card.updateVisibility();
    };

    img1.onerror = () => {
      card.dataset.hasPhoto1 = 'false';
      card.classList.remove('card-vertical');
      card.updateVisibility();
    };

    img2.onload = () => {
      if (img2.dataset.deleted === 'true') return;
      img2.style.opacity = '1';
      card.dataset.hasPhoto2 = 'true';
      card.updateVisibility();
    };

    img2.onerror = () => {
      card.dataset.hasPhoto2 = 'false';
      card.updateVisibility();
    };

    if (hasPhoto1 && img1.complete && img1.naturalWidth > 0) img1.onload();
    if (hasPhoto2 && img2.complete && img2.naturalWidth > 0) img2.onload();

    card.updateVisibility();
    return card;
  }

  // =========================================================================
  // EDIÇÃO INSTANTÂNEA DE FAMÍLIA (CLICANDO NO BADGE DA FAMÍLIA)
  // =========================================================================
  function abrirModalEditarFamilia(item, card) {
    if (!state.isAuthenticated) return;
    itemParaEditarFamilia = item;
    cardParaEditarFamilia = card;

    document.getElementById('editFamilyItemInfo').textContent = `${item.codigo} - ${item.descricao}`;
    const sel = document.getElementById('editFamilySelect');
    sel.innerHTML = '';

    const famList = new Set(state.families);
    if (item.familia) famList.add(item.familia);

    Array.from(famList)
      .sort((a, b) => a.localeCompare(b, 'pt-BR'))
      .forEach(f => {
        const opt = document.createElement('option');
        opt.value = f;
        opt.textContent = f;
        if (f === item.familia) opt.selected = true;
        sel.appendChild(opt);
      });

    document.getElementById('editFamilyModal').classList.add('active');
    setTimeout(() => sel.focus(), 100);
  }

  async function salvarNovaFamilia(novaFamiliaRaw) {
    const item = itemParaEditarFamilia;
    const card = cardParaEditarFamilia;
    if (!item || !card) return;

    itemParaEditarFamilia = null;
    cardParaEditarFamilia = null;
    document.getElementById('editFamilyModal').classList.remove('active');

    const familiaAnterior = item.familia;
    const novaFamilia = String(novaFamiliaRaw || '').trim();

    if (!novaFamilia || familiaAnterior === novaFamilia) {
      showToast('Nenhuma alteração feita na família.');
      return;
    }

    // 1. ATUALIZA NA HORA NA TELA (INCLUINDO VISIBILIDADE DO BOTÃO FDS)
    item.familia = novaFamilia;
    item.searchIndex = normalizeString(`${item.codigo} ${item.descricao} ${item.familia} ${item.localizacao}`);

    const famSpan = card.querySelector('.family-text');
    if (famSpan) famSpan.textContent = novaFamilia;
    if (card.updateFdsUI) card.updateFdsUI(false);

    extractFamiliesAndUnits();
    rebuildInventoryItems();
    renderCategories();
    saveLocalCache();
    showToast(`🏷️ Salvando família ${novaFamilia}...`, 2200);

    // 2. GRAVA NA PLANILHA EM SEGUNDO PLANO
    try {
      const res = await fetch(CONFIG.API_URL, {
        method: 'POST',
        body: JSON.stringify({
          action: 'alterar_familia',
          codigo: item.codigo,
          familia: novaFamilia
        })
      });
      const result = await res.json();
      if (res.ok && (result.status === 'sucesso' || result.result === 'sucesso')) {
        showToast(`✅ Família alterada para ${novaFamilia}!`);
      } else {
        throw new Error(result.detalhe || JSON.stringify(result));
      }
    } catch (err) {
      // Reverte automaticamente em caso de erro de rede
      item.familia = familiaAnterior;
      item.searchIndex = normalizeString(`${item.codigo} ${item.descricao} ${item.familia} ${item.localizacao}`);
      if (famSpan) famSpan.textContent = familiaAnterior;
      if (card.updateFdsUI) card.updateFdsUI(false);
      extractFamiliesAndUnits();
      renderCategories();
      saveLocalCache();
      alert('Erro ao salvar família na planilha: ' + err.message);
    }
  }

  // =========================================================================
  // EDIÇÃO INSTANTÂNEA DE UNIDADE DE MEDIDA (CLICANDO NO BADGE DA UNIDADE)
  // =========================================================================
  function abrirModalEditarUnidade(item, card) {
    if (!state.isAuthenticated) return;
    itemParaEditarUnidade = item;
    cardParaEditarUnidade = card;

    document.getElementById('editUnitItemInfo').textContent = `${item.codigo} - ${item.descricao}`;
    const sel = document.getElementById('editUnitSelect');
    sel.innerHTML = '';

    const unitList = new Set(state.units);
    if (item.unidade) unitList.add(item.unidade);

    Array.from(unitList)
      .sort((a, b) => a.localeCompare(b, 'pt-BR'))
      .forEach(u => {
        const opt = document.createElement('option');
        opt.value = u;
        opt.textContent = u;
        if (u === item.unidade) opt.selected = true;
        sel.appendChild(opt);
      });

    document.getElementById('editUnitModal').classList.add('active');
    setTimeout(() => sel.focus(), 100);
  }

  async function salvarNovaUnidade(novaUnidadeRaw) {
    const item = itemParaEditarUnidade;
    const card = cardParaEditarUnidade;
    if (!item || !card) return;

    itemParaEditarUnidade = null;
    cardParaEditarUnidade = null;
    document.getElementById('editUnitModal').classList.remove('active');

    const unidadeAnterior = item.unidade;
    const novaUnidade = String(novaUnidadeRaw || '').trim().toUpperCase();

    if (!novaUnidade || unidadeAnterior === novaUnidade) {
      showToast('Nenhuma alteração feita na unidade de medida.');
      return;
    }

    // 1. Atualiza na hora na tela
    item.unidade = novaUnidade;
    const umSpan = card.querySelector('.um-text');
    if (umSpan) umSpan.textContent = novaUnidade;

    extractFamiliesAndUnits();
    rebuildInventoryItems();
    saveLocalCache();
    showToast(`📏 Salvando unidade ${novaUnidade}...`, 2200);

    // 2. Grava na Coluna D da planilha em segundo plano
    try {
      const res = await fetch(CONFIG.API_URL, {
        method: 'POST',
        body: JSON.stringify({
          action: 'alterar_unidade',
          codigo: item.codigo,
          unidade: novaUnidade
        })
      });
      const result = await res.json();
      if (res.ok && (result.status === 'sucesso' || result.result === 'sucesso')) {
        showToast(`✅ Unidade alterada para ${novaUnidade}!`);
      } else {
        throw new Error(result.detalhe || JSON.stringify(result));
      }
    } catch (err) {
      item.unidade = unidadeAnterior;
      if (umSpan) umSpan.textContent = unidadeAnterior;
      extractFamiliesAndUnits();
      saveLocalCache();
      alert('Erro ao salvar unidade de medida na planilha: ' + err.message);
    }
  }

  // =========================================================================
  // EXCLUSÃO DE ITEM COM CONFIRMAÇÃO (PLANILHA + FOTOS + FDS)
  // =========================================================================
  function abrirModalExcluirItem(item) {
    if (!state.isAuthenticated) return;
    itemParaExcluirDefinitivo = item;
    document.getElementById('deleteItemDesc').innerHTML =
      `Tem certeza que deseja excluir o item:<br><b>${escapeHtml(item.codigo)}</b> - ${escapeHtml(item.descricao)}?`;
    document.getElementById('deleteItemModal').classList.add('active');
  }

  async function executarExclusaoItem() {
    const item = itemParaExcluirDefinitivo;
    if (!item) return;

    itemParaExcluirDefinitivo = null;
    document.getElementById('deleteItemModal').classList.remove('active');

    const indexOriginal = state.allItems.findIndex(i => i.codigo === item.codigo);
    if (indexOriginal === -1) return;

    // 1. Remove imediatamente da tela e atualiza contador/filtros
    state.allItems.splice(indexOriginal, 1);
    extractFamiliesAndUnits();
    if (state.selectedFamily !== 'TODOS' && !state.families.includes(state.selectedFamily)) {
      state.selectedFamily = 'TODOS';
    }
    renderCategories();
    applyFilters();
    saveLocalCache();
    showToast(`🗑️ Excluindo item ${item.codigo} da planilha...`, 3000);

    // 2. Exclui linha na planilha e limpa arquivos no Drive em segundo plano
    try {
      const res = await fetch(CONFIG.API_URL, {
        method: 'POST',
        body: JSON.stringify({
          action: 'excluir_item',
          codigo: item.codigo
        })
      });
      const result = await res.json();
      if (res.ok && (result.status === 'sucesso' || result.result === 'sucesso')) {
        showToast(`✅ Item ${item.codigo} excluído com sucesso!`);
      } else {
        throw new Error(result.detalhe || JSON.stringify(result));
      }
    } catch (err) {
      // Reverte caso ocorra erro de rede ou permissão
      state.allItems.splice(indexOriginal, 0, item);
      extractFamiliesAndUnits();
      renderCategories();
      applyFilters();
      saveLocalCache();
      alert('Erro ao excluir item na planilha: ' + err.message);
    }
  }

  // =========================================================================
  // GESTÃO DE FDS (SOMENTE PDF - INFLAMÁVEL, COLAS, ADESIVOS, TINTAS, LUBRIFICANTES)
  // =========================================================================
  function abrirModalGerenciarFds(item, card) {
    itemFdsAtual = item;
    cardFdsAtual = card;
    document.getElementById('fdsModalItemInfo').innerHTML = `<b>${escapeHtml(item.codigo)}</b><br>${escapeHtml(item.descricao)}`;
    document.getElementById('fdsActionModal').classList.add('active');
  }

  function selecionarEEnviarFds(item, card) {
    if (!state.isAuthenticated) return;

    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'application/pdf,.pdf';
    inp.style.display = 'none';
    document.body.appendChild(inp);

    inp.onchange = async () => {
      const file = inp.files[0];
      document.body.removeChild(inp);
      if (!file) return;

      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      if (!isPdf) {
        alert('Apenas arquivos em formato PDF (.pdf) são aceitos para a FDS!');
        return;
      }

      if (file.size > CONFIG.MAX_PDF_BYTES) {
        alert(`O PDF excede o limite de ${Math.round(CONFIG.MAX_PDF_BYTES / 1024 / 1024)} MB.`);
        return;
      }

      if (card.updateFdsUI) card.updateFdsUI(true);
      showToast(`☁️ Enviando FDS (PDF) de ${item.codigo}...`, 4000);

      try {
        const pdfBase64 = await readFileAsDataUrl(file);
        const res = await fetch(CONFIG.API_URL, {
          method: 'POST',
          body: JSON.stringify({
            action: 'upload_fds',
            codigo: item.codigo,
            pdf: pdfBase64
          })
        });
        const result = await res.json();

        if (res.ok && (result.status === 'sucesso' || result.result === 'sucesso') && result.fdsUrl) {
          item.fds = result.fdsUrl;
          saveLocalCache();
          showToast(`✅ FDS (PDF) de ${item.codigo} salva com sucesso!`);
        } else {
          throw new Error(result.detalhe || JSON.stringify(result));
        }
      } catch (err) {
        alert('Erro ao enviar PDF da FDS: ' + err.message);
      } finally {
        if (card.updateFdsUI) card.updateFdsUI(false);
      }
    };

    inp.click();
  }

  async function excluirFdsAtual() {
    const item = itemFdsAtual;
    const card = cardFdsAtual;
    if (!item || !card) return;

    if (!confirm(`Deseja realmente excluir o PDF da FDS do item ${item.codigo}?`)) {
      return;
    }

    document.getElementById('fdsActionModal').classList.remove('active');
    itemFdsAtual = null;
    cardFdsAtual = null;

    const prevFds = item.fds;
    item.fds = '';
    saveLocalCache();
    if (card.updateFdsUI) card.updateFdsUI(false);
    showToast(`🗑️ Excluindo FDS de ${item.codigo}...`, 2500);

    try {
      const res = await fetch(CONFIG.API_URL, {
        method: 'POST',
        body: JSON.stringify({
          action: 'excluir_fds',
          codigo: item.codigo
        })
      });
      const result = await res.json();
      if (res.ok && (result.status === 'sucesso' || result.result === 'sucesso')) {
        showToast(`✅ FDS (PDF) excluída com sucesso!`);
      } else {
        throw new Error(result.detalhe || JSON.stringify(result));
      }
    } catch (err) {
      item.fds = prevFds;
      saveLocalCache();
      if (card.updateFdsUI) card.updateFdsUI(false);
      alert('Falha ao excluir PDF da FDS: ' + err.message);
    }
  }

  // =========================================================================
  // UPLOAD RÁPIDO DE FOTO (ATUALIZAÇÃO INSTANTÂNEA NA TELA + ENVIO EM 2º PLANO)
  // =========================================================================
  function handleUpload(item, card, btn, photoIndex) {
    acaoDeCameraPendente = () => {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = 'image/*';
      inp.style.display = 'none';
      document.body.appendChild(inp);

      inp.onchange = async () => {
        const file = inp.files[0];
        document.body.removeChild(inp);
        if (!file) return;

        const prevFoto = photoIndex === 1 ? item.foto : item.foto2;
        const prevHas = photoIndex === 1 ? card.dataset.hasPhoto1 : card.dataset.hasPhoto2;
        const prevVertical = card.classList.contains('card-vertical');

        try {
          showToast(`⏳ Otimizando foto ${photoIndex}...`, 2500);
          const { b64, width, height } = await compressImageFile(file);

          const targetImg = card.querySelector('.img-' + photoIndex);
          targetImg.dataset.deleted = 'false';
          targetImg.src = b64;
          targetImg.style.opacity = '1';
          targetImg.style.display = 'block';

          if (photoIndex === 1) {
            if (height > width) card.classList.add('card-vertical');
            else card.classList.remove('card-vertical');
            item.foto = b64;
            card.dataset.hasPhoto1 = 'true';
          } else {
            item.foto2 = b64;
            card.dataset.hasPhoto2 = 'true';
          }

          if (card.updateVisibility) card.updateVisibility();

          const actionBtns = card.querySelectorAll('.card-actions-container button');
          actionBtns.forEach(b => { b.disabled = true; });
          const activeBtn = card.querySelector(photoIndex === 1 ? '.btn-p1' : '.btn-p2');
          if (activeBtn) activeBtn.innerHTML = '⏳ Salvando...';

          showToast(`☁️ Enviando foto ${photoIndex} em segundo plano...`, 3500);

          const res = await fetch(CONFIG.API_URL, {
            method: 'POST',
            body: JSON.stringify({
              action: 'upload_foto',
              codigo: item.codigo,
              foto: b64,
              indice: photoIndex
            })
          });
          const result = await res.json();

          if (res.ok && (result.status === 'sucesso' || result.result === 'sucesso')) {
            if (result.fotoUrl) {
              if (photoIndex === 1) item.foto = result.fotoUrl;
              else item.foto2 = result.fotoUrl;
            }
            saveLocalCache();
            showToast(`✅ Foto ${photoIndex} de ${item.codigo} salva!`);
          } else {
            throw new Error(result.detalhe || JSON.stringify(result));
          }
        } catch (err) {
          if (photoIndex === 1) {
            item.foto = prevFoto;
            card.dataset.hasPhoto1 = prevHas;
            card.classList.toggle('card-vertical', prevVertical);
          } else {
            item.foto2 = prevFoto;
            card.dataset.hasPhoto2 = prevHas;
          }
          const targetImg = card.querySelector('.img-' + photoIndex);
          if (prevFoto) {
            targetImg.src = prevFoto;
          } else {
            targetImg.dataset.deleted = 'true';
            targetImg.removeAttribute('src');
          }
          alert('Falha ao salvar foto: ' + err.message);
        } finally {
          if (card.updateVisibility) card.updateVisibility();
        }
      };
      inp.click();
    };

    document.getElementById('cameraTipModal').classList.add('active');
  }

  // =========================================================================
  // EXCLUSÃO RÁPIDA DE FOTO (OTIMISTA + DRIVE INDEXADO)
  // =========================================================================
  function abrirModalExcluirFoto(item, card) {
    itemParaExcluir = item;
    cardParaExcluir = card;

    const h1 = card.dataset.hasPhoto1 === 'true';
    const h2 = card.dataset.hasPhoto2 === 'true';

    const btn1 = document.getElementById('btnDeletePhoto1');
    const btn2 = document.getElementById('btnDeletePhoto2');

    btn1.disabled = !h1;
    btn1.style.opacity = h1 ? '1' : '0.4';
    btn1.textContent = h1 ? '🗑️ Excluir Foto 1' : 'Foto 1 (Sem imagem)';

    btn2.disabled = !h2;
    btn2.style.opacity = h2 ? '1' : '0.4';
    btn2.textContent = h2 ? '🗑️ Excluir Foto 2' : 'Foto 2 (Sem imagem)';

    document.getElementById('deletePhotoDesc').innerHTML = `Item <b>${escapeHtml(item.codigo)}</b>:<br>Deseja excluir a Foto 1 ou a Foto 2?`;
    document.getElementById('deletePhotoModal').classList.add('active');
  }

  async function executarExclusaoFoto(photoIndex) {
    const item = itemParaExcluir;
    const card = cardParaExcluir;
    if (!item || !card) return;

    itemParaExcluir = null;
    cardParaExcluir = null;
    document.getElementById('deletePhotoModal').classList.remove('active');

    const prevFoto = photoIndex === 1 ? item.foto : item.foto2;
    const prevHas = photoIndex === 1 ? card.dataset.hasPhoto1 : card.dataset.hasPhoto2;
    const prevVertical = card.classList.contains('card-vertical');

    const targetImg = card.querySelector('.img-' + photoIndex);
    targetImg.dataset.deleted = 'true';
    targetImg.removeAttribute('src');
    targetImg.style.opacity = '0';

    if (photoIndex === 1) {
      item.foto = '';
      card.dataset.hasPhoto1 = 'false';
      card.classList.remove('card-vertical');
    } else {
      item.foto2 = '';
      card.dataset.hasPhoto2 = 'false';
    }
    saveLocalCache();
    if (card.updateVisibility) card.updateVisibility();
    showToast(`🗑️ Excluindo foto ${photoIndex}...`, 2500);

    try {
      const res = await fetch(CONFIG.API_URL, {
        method: 'POST',
        body: JSON.stringify({
          action: 'excluir_foto',
          codigo: item.codigo,
          foto: '',
          indice: photoIndex,
          excluir: true
        })
      });
      const result = await res.json();
      if (res.ok && (result.status === 'sucesso' || result.result === 'sucesso')) {
        showToast(`✅ Foto ${photoIndex} excluída com sucesso!`);
      } else {
        throw new Error(result.detalhe || JSON.stringify(result));
      }
    } catch (err) {
      if (photoIndex === 1) {
        item.foto = prevFoto;
        card.dataset.hasPhoto1 = prevHas;
        card.classList.toggle('card-vertical', prevVertical);
      } else {
        item.foto2 = prevFoto;
        card.dataset.hasPhoto2 = prevHas;
      }
      if (prevFoto) {
        targetImg.dataset.deleted = 'false';
        targetImg.src = prevFoto;
        targetImg.style.opacity = '1';
      }
      saveLocalCache();
      if (card.updateVisibility) card.updateVisibility();
      alert('Falha ao excluir foto: ' + err.message);
    }
  }

  // =========================================================================
  // EDIÇÃO INSTANTÂNEA DE LOCALIZAÇÃO
  // =========================================================================
  function abrirModalEditarLocal(item, card) {
    itemParaEditarLocal = item;
    cardParaEditarLocal = card;

    document.getElementById('editLocationItemInfo').textContent = `${item.codigo} - ${item.descricao}`;
    const input = document.getElementById('editLocationInput');
    input.value = item.localizacao === '-' ? '' : item.localizacao;

    document.getElementById('editLocationModal').classList.add('active');
    setTimeout(() => input.focus(), 100);
  }

  async function salvarNovaLocalizacao(novaLocalizacao) {
    const item = itemParaEditarLocal;
    const card = cardParaEditarLocal;
    if (!item || !card) return;

    itemParaEditarLocal = null;
    cardParaEditarLocal = null;
    document.getElementById('editLocationModal').classList.remove('active');

    const locAnterior = item.localizacao;
    const locFormatada = novaLocalizacao.trim().toUpperCase() || '-';

    if (locAnterior === locFormatada) {
      showToast('Nenhuma alteração feita na localização.');
      return;
    }

    item.localizacao = locFormatada;
    item.searchIndex = normalizeString(`${item.codigo} ${item.descricao} ${item.familia} ${item.localizacao}`);
    const localSpan = card.querySelector('.local-text');
    if (localSpan) localSpan.textContent = locFormatada;
    rebuildInventoryItems();
    saveLocalCache();
    showToast(`📍 Salvando localização ${locFormatada}...`, 2200);

    try {
      const res = await fetch(CONFIG.API_URL, {
        method: 'POST',
        body: JSON.stringify({
          action: 'alterar_localizacao',
          codigo: item.codigo,
          localizacao: locFormatada
        })
      });
      const result = await res.json();
      if (res.ok && (result.status === 'sucesso' || result.result === 'sucesso')) {
        showToast(`✅ Localização salva: ${locFormatada}`);
      } else {
        throw new Error(result.detalhe || JSON.stringify(result));
      }
    } catch (err) {
      item.localizacao = locAnterior;
      item.searchIndex = normalizeString(`${item.codigo} ${item.descricao} ${item.familia} ${item.localizacao}`);
      if (localSpan) localSpan.textContent = locAnterior;
      saveLocalCache();
      alert('Erro ao salvar localização na planilha: ' + err.message);
    }
  }

  // =========================================================================
  // ADICIONAR NOVO ITEM (BOTÃO FLUTUANTE INFERIOR - SOMENTE LOGADO)
  // =========================================================================
  function populateNewItemSelects() {
    const selUnidade = document.getElementById('newItemUnidade');
    const selFamilia = document.getElementById('newItemFamilia');

    selUnidade.innerHTML = '<option value="">Selecione...</option>';
    state.units.forEach(u => {
      const opt = document.createElement('option');
      opt.value = u;
      opt.textContent = u;
      selUnidade.appendChild(opt);
    });

    selFamilia.innerHTML = '<option value="">Selecione a família...</option>';
    state.families.forEach(f => {
      const opt = document.createElement('option');
      opt.value = f;
      opt.textContent = f;
      selFamilia.appendChild(opt);
    });
  }

  function updateCodigoCounter(val) {
    const counter = document.getElementById('newItemCodigoCounter');
    const len = val.length;
    counter.textContent = `${len} / 12 dígitos`;
    counter.classList.remove('valid', 'invalid');
    if (len === 12) counter.classList.add('valid');
    else if (len > 0) counter.classList.add('invalid');
  }

  function resetNewItemPhoto() {
    novaFotoBase64 = '';
    const fileInput = document.getElementById('newItemPhotoInput');
    if (fileInput) fileInput.value = '';
    document.getElementById('newItemPhotoPreviewWrap').style.display = 'none';
    document.getElementById('newItemPhotoThumb').src = '';
    document.getElementById('newItemPhotoName').textContent = '';
    document.getElementById('btnNewItemPhoto').textContent = '📸 Adicionar Foto (Opcional)';
  }

  function abrirModalAdicionarItem() {
    if (!state.isAuthenticated) {
      showToast('🔒 Faça login para adicionar novos itens.');
      return;
    }

    populateNewItemSelects();
    document.getElementById('addItemForm').reset();
    document.getElementById('addItemErrorMsg').style.display = 'none';
    updateCodigoCounter('');
    resetNewItemPhoto();

    document.getElementById('addItemModal').classList.add('active');
    setTimeout(() => document.getElementById('newItemCodigo').focus(), 100);
  }

  async function submeterNovoItem(e) {
    e.preventDefault();
    if (!state.isAuthenticated) return;

    const errEl = document.getElementById('addItemErrorMsg');
    errEl.style.display = 'none';

    const codigo = document.getElementById('newItemCodigo').value.replace(/\D/g, '').trim();
    const descricao = document.getElementById('newItemDescricao').value.trim().toUpperCase();
    const unidade = document.getElementById('newItemUnidade').value.trim();
    const localizacao = document.getElementById('newItemLocalizacao').value.trim().toUpperCase();
    const familia = document.getElementById('newItemFamilia').value.trim();

    if (!/^\d{12}$/.test(codigo)) {
      errEl.textContent = 'O CÓDIGO deve conter exatamente 12 números (nem mais, nem menos).';
      errEl.style.display = 'block';
      document.getElementById('newItemCodigo').focus();
      return;
    }

    if (!descricao || !unidade || !localizacao || !familia) {
      errEl.textContent = 'Preencha todos os campos obrigatórios (Código, Descrição, Un. de Medida, Localização e Família).';
      errEl.style.display = 'block';
      return;
    }

    const jaExiste = state.allItems.some(i => i.codigo === codigo);
    if (jaExiste) {
      errEl.textContent = `O código ${codigo} já está cadastrado no catálogo!`;
      errEl.style.display = 'block';
      document.getElementById('newItemCodigo').focus();
      return;
    }

    const fotoEnviar = novaFotoBase64;
    const novoItem = {
      id: Date.now(),
      codigo,
      familia,
      descricao,
      unidade,
      localizacao,
      foto: fotoEnviar || '',
      foto2: '',
      fds: '',
      saldo: null,
      valor: null,
      searchIndex: normalizeString(`${codigo} ${descricao} ${familia} ${localizacao}`)
    };

    document.getElementById('addItemModal').classList.remove('active');
    resetNewItemPhoto();

    state.allItems.unshift(novoItem);
    extractFamiliesAndUnits();
    renderCategories();
    applyFilters();
    saveLocalCache();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    showToast(`⏳ Salvando item ${codigo} na planilha...`, 3500);

    try {
      const res = await fetch(CONFIG.API_URL, {
        method: 'POST',
        body: JSON.stringify({
          action: 'adicionar_item',
          codigo,
          familia,
          descricao,
          unidade,
          localizacao,
          foto: fotoEnviar || ''
        })
      });
      const result = await res.json();
      if (res.ok && (result.status === 'sucesso' || result.result === 'sucesso')) {
        if (result.fotoUrl) {
          novoItem.foto = result.fotoUrl;
        }
        saveLocalCache();
        showToast(`✅ Item ${codigo} cadastrado com sucesso!`);
      } else {
        throw new Error(result.detalhe || JSON.stringify(result));
      }
    } catch (err) {
      state.allItems = state.allItems.filter(i => i.codigo !== codigo);
      extractFamiliesAndUnits();
      renderCategories();
      applyFilters();
      saveLocalCache();
      alert('Erro ao cadastrar novo item: ' + err.message);
    }
  }

  // =========================================================================
  // MÓDULO DE INVENTÁRIO FÍSICO (BIPAGEM COLETOR + PAINEL DE CONTROLE)
  // =========================================================================
  function normalizeLancamento(l) {
    return {
      id: String(l.id || ''),
      dataHora: String(l.dataHora || ''),
      registro: String(l.registro || '').trim(),
      codigo: String(l.codigo || l.item || '').trim(),
      descricao: String(l.descricao || '').trim(),
      deposito: String(l.deposito || 'AM').trim() || 'AM',
      localizacao: String(l.localizacao || '-').trim() || '-',
      contagem: parseInt(l.contagem || 1, 10) || 1,
      quantidade: parseSaldoValue(l.quantidade) ?? 0
    };
  }

  function rebuildInventoryItems() {
    // Monta a base unificada do Inventário (1 linha por código):
    // Fonte principal: TODOS os itens da aba SALDO ATUAL (unificados e somados),
    // enriquecidos com localização, família e foto do Catálogo (AM BASE ORIGINAL) quando existirem.
    const catalogMap = new Map();
    for (let i = 0; i < state.allItems.length; i++) {
      const cat = state.allItems[i];
      if (cat.codigo) catalogMap.set(cat.codigo, cat);
    }

    const invMap = new Map();

    if (Array.isArray(state.saldoItemsRaw) && state.saldoItemsRaw.length > 0) {
      for (let i = 0; i < state.saldoItemsRaw.length; i++) {
        const raw = state.saldoItemsRaw[i];
        const codigo = String(raw.c ?? raw.codigo ?? '').trim();
        if (!codigo) continue;

        const saldoVal = parseSaldoValue(raw.s ?? raw.saldo);
        const valorRaw = parseSaldoValue(raw.v ?? raw.valor);
        const descRaw = String(raw.d ?? raw.descricao ?? '').trim();
        const unRaw = String(raw.u ?? raw.unidade ?? '').trim();
        const locRaw = String(raw.l ?? raw.localizacao ?? '').trim();
        const depRaw = String(raw.p ?? raw.deposito ?? 'AM').trim() || 'AM';

        // Garantia extra no frontend: se vier código repetido, consolida em 1 única linha somando o saldo
        if (invMap.has(codigo)) {
          const prev = invMap.get(codigo);
          if (saldoVal !== null) {
            prev.saldo = Math.round(((prev.saldo ?? 0) + saldoVal) * 10000) / 10000;
          }
          if ((!prev.localizacao || prev.localizacao === '-') && locRaw) {
            prev.localizacao = locRaw;
          }
          if (prev.valor === null && valorRaw !== null) {
            prev.valor = valorRaw;
          }
          continue;
        }

        const cat = catalogMap.get(codigo) || null;
        const catLoc = cat && cat.localizacao && cat.localizacao !== '-' ? cat.localizacao : '';
        const localizacaoFinal = catLoc || locRaw || '-';
        const descricaoFinal = (cat && cat.descricao) ? cat.descricao : (descRaw || 'SEM DESCRIÇÃO');
        const unidadeFinal = (cat && cat.unidade) ? cat.unidade : (unRaw || 'UN');
        const familiaFinal = (cat && cat.familia) ? cat.familia : 'SALDO ATUAL';
        const valorFinal = valorRaw !== null ? valorRaw : (cat ? cat.valor : null);

        invMap.set(codigo, {
          codigo,
          descricao: descricaoFinal,
          unidade: unidadeFinal,
          localizacao: localizacaoFinal,
          deposito: depRaw,
          familia: familiaFinal,
          foto: cat ? cat.foto : '',
          saldo: saldoVal,
          valor: valorFinal,
          emCatalogo: Boolean(cat),
          searchIndex: normalizeString(`${codigo} ${descricaoFinal} ${familiaFinal} ${localizacaoFinal}`)
        });
      }
      // Garantia extra: remove qualquer item cujo saldo consolidado tenha ficado zerado (0)
      invMap.forEach((val, key) => {
        if (val.saldo === null || val.saldo === 0) {
          invMap.delete(key);
        }
      });
    } else {
      // Fallback caso o Apps Script ainda não tenha sido republicado com itensSaldo
      for (let i = 0; i < state.allItems.length; i++) {
        const cat = state.allItems[i];
        if (!cat.codigo || invMap.has(cat.codigo)) continue;
        if (cat.saldo === null || cat.saldo === 0) continue;
        invMap.set(cat.codigo, {
          codigo: cat.codigo,
          descricao: cat.descricao,
          unidade: cat.unidade,
          localizacao: cat.localizacao || '-',
          deposito: 'AM',
          familia: cat.familia || 'GERAL',
          foto: cat.foto || '',
          saldo: cat.saldo,
          valor: cat.valor,
          emCatalogo: true,
          searchIndex: cat.searchIndex
        });
      }
    }

    // Garante que qualquer item já lançado no inventário também apareça no painel (mesmo se não estiver na aba SALDO ATUAL)
    for (let i = 0; i < state.invLancamentos.length; i++) {
      const l = state.invLancamentos[i];
      if (!l.codigo || invMap.has(l.codigo)) continue;
      const cat = catalogMap.get(l.codigo) || null;
      const desc = (cat && cat.descricao) || l.descricao || 'ITEM LANÇADO';
      const un = (cat && cat.unidade) || 'UN';
      const loc = (cat && cat.localizacao) || l.localizacao || '-';
      const fam = (cat && cat.familia) || 'FORA DO SALDO';
      invMap.set(l.codigo, {
        codigo: l.codigo,
        descricao: desc,
        unidade: un,
        localizacao: loc,
        deposito: l.deposito || 'AM',
        familia: fam,
        foto: cat ? cat.foto : '',
        saldo: cat ? cat.saldo : null,
        valor: cat ? cat.valor : null,
        emCatalogo: Boolean(cat),
        searchIndex: normalizeString(`${l.codigo} ${desc} ${fam} ${loc}`)
      });
    }

    state.inventoryItems = Array.from(invMap.values());
  }

  function findItemByCode(codigo) {
    return (
      state.inventoryItems.find(i => i.codigo === codigo) ||
      state.allItems.find(i => i.codigo === codigo) ||
      null
    );
  }

  function getItemCountsMap() {
    // Soma todos os lançamentos por item e por contagem (1, 2 e 3)
    const map = new Map();
    for (let i = 0; i < state.invLancamentos.length; i++) {
      const l = state.invLancamentos[i];
      if (!l.codigo) continue;
      let entry = map.get(l.codigo);
      if (!entry) {
        entry = { c1: null, c2: null, c3: null, totalLancamentos: 0 };
        map.set(l.codigo, entry);
      }
      const qty = Number.isFinite(l.quantidade) ? l.quantidade : 0;
      if (l.contagem === 1) entry.c1 = Math.round(((entry.c1 ?? 0) + qty) * 10000) / 10000;
      else if (l.contagem === 2) entry.c2 = Math.round(((entry.c2 ?? 0) + qty) * 10000) / 10000;
      else if (l.contagem === 3) entry.c3 = Math.round(((entry.c3 ?? 0) + qty) * 10000) / 10000;
      entry.totalLancamentos++;
    }
    return map;
  }

  function getContagemEfetiva(entry) {
    if (!entry) return null;
    if (entry.c3 !== null) return entry.c3;
    if (entry.c2 !== null) return entry.c2;
    if (entry.c1 !== null) return entry.c1;
    return null;
  }

  function syncRegistroInputs(valor) {
    const val = String(valor || '').trim().toUpperCase();
    const invReg = document.getElementById('inv-registro');
    const colReg = document.getElementById('col-registro');
    if (invReg && invReg.value !== val) invReg.value = val;
    if (colReg && colReg.value !== val) colReg.value = val;
    if (val) {
      localStorage.setItem(CONFIG.INV_REGISTRO_KEY, val);
    }
  }

  // =========================================================================
  // SINCRONIZAÇÃO EM TEMPO REAL DO INVENTÁRIO ENTRE TODOS OS APARELHOS (3s)
  // =========================================================================
  function mergeServerLancamentos(serverList) {
    const filtered = serverList.filter(l => !pendingInvDeletes.has(l.id));
    const existingIds = new Set(filtered.map(l => l.id));
    const extras = [];
    pendingInvAdds.forEach((item, id) => {
      if (!existingIds.has(id) && !pendingInvDeletes.has(id)) {
        extras.push(item);
      }
    });
    return extras.length > 0 ? extras.concat(filtered) : filtered;
  }

  function getLancamentosSignature(list) {
    if (!Array.isArray(list) || list.length === 0) return '0';
    return list.map(l => `${l.id}:${l.contagem}:${l.quantidade}`).join('|');
  }

  function updateLiveSyncBadge(status = 'ok') {
    const btn = document.getElementById('btn-inv-live-sync');
    if (!btn) return;
    if (status === 'syncing') {
      btn.textContent = '🔄 Sincronizando...';
      return;
    }
    if (status === 'error') {
      btn.textContent = '🟡 Reconectando...';
      return;
    }
    const hora = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    state.invLastSyncText = hora;
    btn.textContent = `🟢 Ao vivo • ${hora}`;
  }

  async function syncInventoryOnly(forceSheet = false) {
    if (!state.isAuthenticated) return;
    if (invSyncInFlight) return;
    if (!forceSheet && document.visibilityState === 'hidden') return;

    invSyncInFlight = true;
    if (forceSheet) updateLiveSyncBadge('syncing');

    try {
      const revParam = (!forceSheet && state.invRev) ? `&rev=${encodeURIComponent(state.invRev)}` : '';
      const forceParam = forceSheet ? '&force=1' : '';
      const res = await fetch(
        `${CONFIG.API_URL}?modo=inventario${revParam}${forceParam}&t=${Date.now()}`,
        { cache: 'no-store' }
      );
      if (!res.ok) throw new Error('HTTP ' + res.status);

      const data = await res.json();
      if (!data || data.status === 'erro') {
        throw new Error(data?.mensagem || 'Erro ao sincronizar inventário');
      }

      if (data.rev) {
        state.invRev = String(data.rev);
      }

      if (!data.unchanged && Array.isArray(data.lancamentos)) {
        const prevSig = getLancamentosSignature(state.invLancamentos);
        const prevCount = state.invLancamentos.length;
        const merged = mergeServerLancamentos(data.lancamentos.map(normalizeLancamento));
        const newSig = getLancamentosSignature(merged);

        if (prevSig !== newSig) {
          state.invLancamentos = merged;
          rebuildInventoryItems();
          saveInventoryCache();

          if (state.activeView === 'inventory') {
            renderRecentLancamentos();
            updateInvItemPreview(false);
            if (state.invSubView === 'panel') {
              renderInventoryPanel();
            }
          } else if (state.activeView === 'collector') {
            updateCollectorPreview(false);
          }

          const diff = merged.length - prevCount;
          if (!forceSheet && diff > 0) {
            showToast(`🔄 +${diff} ${diff === 1 ? 'novo lançamento recebido' : 'novos lançamentos recebidos'}!`, 2200);
          }
        }
      }

      updateLiveSyncBadge('ok');
      if (forceSheet) {
        showToast('✅ Inventário sincronizado agora!', 1800);
      }
    } catch (err) {
      updateLiveSyncBadge('error');
    } finally {
      invSyncInFlight = false;
    }
  }

  function startInventoryPolling() {
    stopInventoryPolling();
    if (!state.isAuthenticated) return;
    syncInventoryOnly(false);
    invPollTimer = setInterval(() => {
      if (state.activeView === 'inventory' || state.activeView === 'collector') {
        syncInventoryOnly(false);
      } else {
        stopInventoryPolling();
      }
    }, CONFIG.INV_POLL_MS);
  }

  function stopInventoryPolling() {
    if (invPollTimer) {
      clearInterval(invPollTimer);
      invPollTimer = null;
    }
  }

  function ensureLiveSyncButton() {
    const tools = document.querySelector('.inv-top-tools');
    if (!tools || document.getElementById('btn-inv-live-sync')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'btn-inv-live-sync';
    btn.className = 'inv-tool-btn';
    btn.title = 'Atualização automática a cada 3 segundos (clique para sincronizar na hora)';
    btn.textContent = '🟢 Ao vivo';
    btn.addEventListener('click', () => syncInventoryOnly(true));
    tools.insertBefore(btn, tools.firstChild);
  }

  function switchMainView(viewName) {
    if ((viewName === 'inventory' || viewName === 'collector') && !state.isAuthenticated) {
      showToast('🔒 Faça login para acessar o Inventário / Coletor.');
      return;
    }

    state.activeView = viewName;
    const isCat = viewName === 'catalog';
    const isInv = viewName === 'inventory';
    const isCol = viewName === 'collector';

    document.body.classList.toggle('view-inventario', isInv);
    document.body.classList.toggle('view-coletor', isCol);
    document.body.classList.remove('scrolled-down');

    if (DOM.catalogView) DOM.catalogView.style.display = isCat ? 'block' : 'none';
    if (DOM.inventoryView) DOM.inventoryView.style.display = isInv ? 'flex' : 'none';
    if (DOM.collectorView) DOM.collectorView.style.display = isCol ? 'flex' : 'none';

    if (DOM.navBtnHome) DOM.navBtnHome.classList.toggle('active', isCat);
    if (DOM.navBtnInventory) DOM.navBtnInventory.classList.toggle('active', isInv);
    if (DOM.navBtnCollector) DOM.navBtnCollector.classList.toggle('active', isCol);

    if (!isCol) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    if (isInv) {
      ensureLiveSyncButton();
      renderInventoryAll();
      startInventoryPolling();
      if (state.invSubView === 'entry') {
        const regInput = document.getElementById('inv-registro');
        const codeInput = document.getElementById('inv-item-code');
        setTimeout(() => {
          if (regInput && !regInput.value.trim()) regInput.focus();
          else if (codeInput) codeInput.focus();
        }, 80);
      }
    } else if (isCol) {
      const savedReg = localStorage.getItem(CONFIG.INV_REGISTRO_KEY) || '';
      if (savedReg) syncRegistroInputs(savedReg);
      setInvSelectedCount(state.invSelectedCount);
      updateCollectorPreview(false);
      startInventoryPolling();
      const colReg = document.getElementById('col-registro');
      const colCode = document.getElementById('col-item-code');
      setTimeout(() => {
        if (colReg && !colReg.value.trim()) colReg.focus();
        else if (colCode) colCode.focus();
      }, 80);
    } else {
      stopInventoryPolling();
    }
  }

  function switchInventorySubView(subView) {
    state.invSubView = subView;
    const isEntry = subView === 'entry';

    document.getElementById('inv-entry-subview').style.display = isEntry ? 'block' : 'none';
    document.getElementById('inv-panel-subview').style.display = isEntry ? 'none' : 'block';
    document.getElementById('btn-inv-tab-entry').classList.toggle('active', isEntry);
    document.getElementById('btn-inv-tab-panel').classList.toggle('active', !isEntry);

    if (isEntry) {
      renderRecentLancamentos();
      updateInvItemPreview();
      setTimeout(() => {
        const reg = document.getElementById('inv-registro');
        const cod = document.getElementById('inv-item-code');
        if (reg && !reg.value.trim()) reg.focus();
        else if (cod) cod.focus();
      }, 60);
    } else {
      renderInventoryPanel();
      syncInventoryOnly(false);
    }
  }

  function renderInventoryAll() {
    const dtBadge = document.getElementById('inv-date-badge');
    if (dtBadge) {
      dtBadge.textContent = `📅 ${new Date().toLocaleDateString('pt-BR')}`;
    }
    renderRecentLancamentos();
    updateInvItemPreview();
    if (state.invSubView === 'panel') {
      renderInventoryPanel();
    }
  }

  function setInvSelectedCount(num) {
    state.invSelectedCount = num;
    document.querySelectorAll('.inv-count-pill, .col-count-pill').forEach(btn => {
      btn.classList.toggle('active', parseInt(btn.dataset.count, 10) === num);
    });
    updateInvItemPreview(false);
    updateCollectorPreview(false);
  }

  function updateInvCodeCounter(val) {
    const counter = document.getElementById('inv-code-counter');
    if (!counter) return;
    const len = val.length;
    counter.textContent = `${len} / 12 dígitos`;
    counter.classList.remove('valid', 'invalid');
    if (len === 12) counter.classList.add('valid');
    else if (len > 0) counter.classList.add('invalid');
  }

  function updateInvItemPreview(autoFocusQtd = false) {
    const codeInput = document.getElementById('inv-item-code');
    const locInput = document.getElementById('inv-localizacao');
    const depInput = document.getElementById('inv-deposito');
    const clearBtn = document.getElementById('btn-inv-clear-code');
    const previewBox = document.getElementById('inv-item-preview');
    const notFoundBox = document.getElementById('inv-item-notfound');

    if (!codeInput) return;

    const code = codeInput.value.replace(/\D/g, '').slice(0, 12);
    updateInvCodeCounter(code);
    if (clearBtn) clearBtn.style.display = code.length > 0 ? 'block' : 'none';
    if (depInput) depInput.value = 'AM';

    if (code.length < 12) {
      previewBox.style.display = 'none';
      notFoundBox.style.display = 'none';
      if (code.length === 0 && locInput) locInput.value = '';
      return null;
    }

    const item = findItemByCode(code);
    if (!item) {
      previewBox.style.display = 'none';
      notFoundBox.style.display = 'block';
      if (locInput) locInput.value = '';
      return null;
    }

    notFoundBox.style.display = 'none';
    previewBox.style.display = 'flex';

    // Preenche depósito e localização automática do item (se não tiver localização, fica livre/em branco)
    if (depInput) {
      depInput.value = item.deposito || 'AM';
    }
    if (locInput) {
      const hasLoc = item.localizacao && item.localizacao !== '-';
      locInput.value = hasLoc ? item.localizacao : '';
      locInput.placeholder = hasLoc ? 'Preenchimento automático' : 'Sem localização (opcional)';
    }

    const imgEl = document.getElementById('inv-preview-img');
    const noImgEl = document.getElementById('inv-preview-noimg');
    if (item.foto) {
      imgEl.src = item.foto;
      imgEl.style.display = 'block';
      noImgEl.style.display = 'none';
    } else {
      imgEl.style.display = 'none';
      noImgEl.style.display = 'block';
    }

    document.getElementById('inv-preview-family').textContent = item.familia;
    document.getElementById('inv-preview-um').textContent = item.unidade;
    const saldoStr = item.saldo !== null ? formatSaldoBR(item.saldo) : '—';
    document.getElementById('inv-preview-saldo').textContent = `Sistema: ${saldoStr}`;
    document.getElementById('inv-preview-desc').textContent = item.descricao;

    const countsMap = getItemCountsMap();
    const cEntry = countsMap.get(item.codigo);
    const c1Txt = cEntry && cEntry.c1 !== null ? formatSaldoBR(cEntry.c1) : '—';
    const c2Txt = cEntry && cEntry.c2 !== null ? formatSaldoBR(cEntry.c2) : '—';
    const c3Txt = cEntry && cEntry.c3 !== null ? formatSaldoBR(cEntry.c3) : '—';
    document.getElementById('inv-preview-counts').textContent =
      `Já bipado → C1: ${c1Txt} | C2: ${c2Txt} | C3: ${c3Txt}`;

    if (autoFocusQtd) {
      lastInvScanTs = Date.now();
      const qtdInput = document.getElementById('inv-qtd');
      if (qtdInput) {
        qtdInput.focus();
        qtdInput.select();
      }
    }

    return item;
  }

  function resetInvEntryFields(focusCode = true) {
    const codeInput = document.getElementById('inv-item-code');
    const locInput = document.getElementById('inv-localizacao');
    const qtdInput = document.getElementById('inv-qtd');
    if (codeInput) codeInput.value = '';
    if (locInput) locInput.value = '';
    if (qtdInput) qtdInput.value = '';
    updateInvItemPreview(false);
    if (focusCode && codeInput) {
      setTimeout(() => codeInput.focus(), 50);
    }
  }

  async function submeterLancamentoInventario(e) {
    e.preventDefault();
    if (!state.isAuthenticated) return;

    const regInput = document.getElementById('inv-registro');
    const codeInput = document.getElementById('inv-item-code');
    const locInput = document.getElementById('inv-localizacao');
    const qtdInput = document.getElementById('inv-qtd');

    const registro = regInput.value.trim().toUpperCase();
    const codigo = codeInput.value.replace(/\D/g, '').trim();
    const localizacao = locInput.value.trim().toUpperCase() || '-';
    const qtd = parseSaldoValue(qtdInput.value);

    if (!registro) {
      showToast('⚠️ Informe o campo Registro (Operador).');
      regInput.focus();
      return;
    }
    if (!/^\d{12}$/.test(codigo)) {
      showToast('⚠️ O código do item deve ter exatamente 12 números.');
      codeInput.focus();
      return;
    }

    const item = findItemByCode(codigo);
    if (!item) {
      showToast('⚠️ Item não encontrado no catálogo.');
      codeInput.focus();
      return;
    }

    if (qtd === null || qtd < 0) {
      showToast('⚠️ Informe uma quantidade válida (0 ou maior).');
      qtdInput.focus();
      return;
    }

    // Salva o operador para não precisar redigitar nas próximas bipagens
    localStorage.setItem(CONFIG.INV_REGISTRO_KEY, registro);

    const now = new Date();
    const dataHora = now.toLocaleString('pt-BR', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });

    const lancamento = {
      id: `INV-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      dataHora,
      registro,
      codigo: item.codigo,
      descricao: item.descricao,
      deposito: 'AM',
      localizacao: localizacao !== '-' ? localizacao : item.localizacao,
      contagem: state.invSelectedCount,
      quantidade: Math.round(qtd * 10000) / 10000
    };

    // 1. ATUALIZA NA HORA NA TELA (FLUXO ULTRA-RÁPIDO PARA COLETOR)
    pendingInvAdds.set(lancamento.id, lancamento);
    state.invLancamentos.unshift(lancamento);
    rebuildInventoryItems();
    saveInventoryCache();
    renderRecentLancamentos();
    resetInvEntryFields(true);

    const countsMap = getItemCountsMap();
    const cEntry = countsMap.get(item.codigo);
    const acumulado = lancamento.contagem === 1 ? cEntry.c1 : (lancamento.contagem === 2 ? cEntry.c2 : cEntry.c3);
    showToast(`✅ C${lancamento.contagem} lançada (+${formatSaldoBR(lancamento.quantidade)} | Total: ${formatSaldoBR(acumulado)})`);

    // 2. GRAVA NA ABA "INVENTARIO" DA PLANILHA EM SEGUNDO PLANO
    try {
      const res = await fetch(CONFIG.API_URL, {
        method: 'POST',
        body: JSON.stringify({
          action: 'lancar_inventario',
          ...lancamento
        })
      });
      const result = await res.json();
      if (!res.ok || (result.status !== 'sucesso' && result.result !== 'sucesso')) {
        throw new Error(result.detalhe || JSON.stringify(result));
      }
      pendingInvAdds.delete(lancamento.id);
      if (result.rev && result.prevRev && state.invRev === result.prevRev) {
        state.invRev = String(result.rev);
      } else {
        syncInventoryOnly(false);
      }
    } catch (err) {
      pendingInvAdds.delete(lancamento.id);
      state.invLancamentos = state.invLancamentos.filter(l => l.id !== lancamento.id);
      saveInventoryCache();
      renderRecentLancamentos();
      if (state.invSubView === 'panel') renderInventoryPanel();
      alert('Erro ao gravar lançamento na planilha: ' + err.message);
    }
  }

  function renderRecentLancamentos() {
    const listEl = document.getElementById('inv-recent-list');
    const subEl = document.getElementById('inv-recent-subtitle');
    if (!listEl) return;

    const total = state.invLancamentos.length;
    if (subEl) {
      subEl.textContent = total === 1 ? '1 lançamento registrado' : `${total} lançamentos registrados`;
    }

    if (total === 0) {
      listEl.innerHTML = `<div class="inv-empty-mini">Nenhum lançamento registrado neste inventário ainda.</div>`;
      return;
    }

    const recent = state.invLancamentos.slice(0, 30);
    listEl.innerHTML = recent.map(l => `
      <div class="inv-recent-item">
        <div class="inv-recent-left">
          <div class="inv-recent-top">
            <span class="inv-recent-cbadge">C${l.contagem}</span>
            <span class="inv-recent-code">${escapeHtml(l.codigo)}</span>
          </div>
          <div class="inv-recent-desc" title="${escapeHtml(l.descricao)}">${escapeHtml(l.descricao)}</div>
          <div class="inv-recent-meta">
            👤 ${escapeHtml(l.registro)} • 📍 ${escapeHtml(l.localizacao)} • ${escapeHtml(l.dataHora)}
          </div>
        </div>
        <div class="inv-recent-right">
          <span class="inv-recent-qty">+${escapeHtml(formatSaldoBR(l.quantidade))}</span>
          <button type="button" class="inv-btn-undo" data-id="${escapeHtml(l.id)}" title="Desfazer / Excluir este lançamento">🗑️</button>
        </div>
      </div>
    `).join('');

    listEl.querySelectorAll('.inv-btn-undo').forEach(btn => {
      btn.addEventListener('click', () => excluirLancamentoInventario(btn.dataset.id));
    });
  }

  async function excluirLancamentoInventario(id) {
    const idx = state.invLancamentos.findIndex(l => l.id === id);
    if (idx === -1) return;
    const alvo = state.invLancamentos[idx];

    if (!confirm(`Deseja excluir este lançamento?\nItem: ${alvo.codigo} (C${alvo.contagem}: +${formatSaldoBR(alvo.quantidade)})`)) {
      return;
    }

    pendingInvDeletes.add(alvo.id);
    pendingInvAdds.delete(alvo.id);
    state.invLancamentos.splice(idx, 1);
    saveInventoryCache();
    renderRecentLancamentos();
    updateInvItemPreview(false);
    if (state.invSubView === 'panel') renderInventoryPanel();
    showToast(`🗑️ Removendo lançamento...`, 2200);

    try {
      const res = await fetch(CONFIG.API_URL, {
        method: 'POST',
        body: JSON.stringify({
          action: 'excluir_lancamento_inventario',
          id: alvo.id,
          codigo: alvo.codigo
        })
      });
      const result = await res.json();
      if (res.ok && (result.status === 'sucesso' || result.result === 'sucesso')) {
        pendingInvDeletes.delete(alvo.id);
        if (result.rev && result.prevRev && state.invRev === result.prevRev) {
          state.invRev = String(result.rev);
        } else {
          syncInventoryOnly(false);
        }
        showToast('✅ Lançamento removido!');
      } else {
        throw new Error(result.detalhe || JSON.stringify(result));
      }
    } catch (err) {
      pendingInvDeletes.delete(alvo.id);
      state.invLancamentos.splice(idx, 0, alvo);
      saveInventoryCache();
      renderRecentLancamentos();
      if (state.invSubView === 'panel') renderInventoryPanel();
      alert('Erro ao remover lançamento da planilha: ' + err.message);
    }
  }

  async function limparTodoInventario() {
    if (state.invLancamentos.length === 0) {
      showToast('Não há lançamentos de inventário para zerar.');
      return;
    }
    if (!confirm(`ATENÇÃO: Isso vai apagar TODOS os ${state.invLancamentos.length} lançamentos da aba INVENTARIO para iniciar uma nova contagem do zero.\n\nDeseja continuar?`)) {
      return;
    }
    const check = prompt('Digite ZERAR para confirmar a limpeza de todas as contagens:');
    if (!check || check.trim().toUpperCase() !== 'ZERAR') {
      showToast('Limpeza cancelada.');
      return;
    }

    const backup = [...state.invLancamentos];
    state.invLancamentos = [];
    saveInventoryCache();
    renderInventoryAll();
    showToast('🧹 Zerando contagens na planilha...', 3000);

    try {
      const res = await fetch(CONFIG.API_URL, {
        method: 'POST',
        body: JSON.stringify({
          action: 'limpar_inventario',
          codigo: '000000000000'
        })
      });
      const result = await res.json();
      if (res.ok && (result.status === 'sucesso' || result.result === 'sucesso')) {
        pendingInvAdds.clear();
        pendingInvDeletes.clear();
        if (result.rev) state.invRev = String(result.rev);
        showToast('✅ Inventário zerado! Pronto para nova contagem.');
      } else {
        throw new Error(result.detalhe || JSON.stringify(result));
      }
    } catch (err) {
      state.invLancamentos = backup;
      saveInventoryCache();
      renderInventoryAll();
      alert('Erro ao limpar inventário: ' + err.message);
    }
  }

  // MONTAGEM DOS DADOS DO PAINEL DE CONTROLE
  function buildInventoryPanelRows() {
    const countsMap = getItemCountsMap();
    const baseList = state.inventoryItems.length > 0 ? state.inventoryItems : state.allItems;

    return baseList.map(item => {
      const cEntry = countsMap.get(item.codigo) || null;
      const c1 = cEntry ? cEntry.c1 : null;
      const c2 = cEntry ? cEntry.c2 : null;
      const c3 = cEntry ? cEntry.c3 : null;
      const ativa = getContagemEfetiva(cEntry);
      const saldoSys = item.saldo;
      const valorUnit = item.valor;

      let difQtd = null;
      let difValor = null;

      if (ativa !== null) {
        const baseSys = saldoSys !== null ? saldoSys : 0;
        difQtd = Math.round((ativa - baseSys) * 10000) / 10000;
        if (valorUnit !== null && Number.isFinite(valorUnit)) {
          difValor = Math.round(difQtd * valorUnit * 100) / 100;
        }
      }

      return {
        codigo: item.codigo,
        descricao: item.descricao,
        unidade: item.unidade,
        localizacao: item.localizacao,
        familia: item.familia,
        saldo: saldoSys,
        valor: valorUnit,
        c1,
        c2,
        c3,
        ativa,
        difQtd,
        difValor,
        searchIndex: item.searchIndex
      };
    });
  }

  function renderInventoryPanel() {
    const allRows = buildInventoryPanelRows();

    // 1. Atualiza KPIs Globais (sempre sobre o inventário inteiro)
    let contados = 0;
    let bateram = 0;
    let totalSobrasRs = 0;
    let totalFaltasRs = 0;

    allRows.forEach(r => {
      if (r.ativa !== null) {
        contados++;
        if (r.difQtd === 0) bateram++;
        if (r.difValor !== null) {
          if (r.difValor > 0) totalSobrasRs += r.difValor;
          else if (r.difValor < 0) totalFaltasRs += r.difValor;
        }
      }
    });

    const pctAcc = contados > 0 ? Math.round((bateram / contados) * 100) : 0;
    const liquidoRs = Math.round((totalSobrasRs + totalFaltasRs) * 100) / 100;

    document.getElementById('kpi-contados').textContent = `${contados} / ${allRows.length}`;
    document.getElementById('kpi-acuracidade').textContent = `${bateram} (${pctAcc}%)`;
    document.getElementById('kpi-sobras').textContent = formatCurrencyBR(Math.round(totalSobrasRs * 100) / 100);
    document.getElementById('kpi-faltas').textContent = formatCurrencyBR(Math.round(totalFaltasRs * 100) / 100);

    const kpiLiq = document.getElementById('kpi-liquido');
    kpiLiq.textContent = formatCurrencyBR(liquidoRs);
    kpiLiq.classList.remove('inv-val-pos', 'inv-val-neg');
    if (liquidoRs > 0) kpiLiq.classList.add('inv-val-pos');
    else if (liquidoRs < 0) kpiLiq.classList.add('inv-val-neg');

    // 2. Aplica filtro de status e barra de pesquisa do painel
    const terms = state.invPanelSearch.trim().split(/\s+/).filter(Boolean).map(normalizeString);
    let rows = allRows.filter(r => {
      if (state.invPanelFilter === 'CONTADOS' && r.ativa === null) return false;
      if (state.invPanelFilter === 'NAO_CONTADOS' && r.ativa !== null) return false;
      if (state.invPanelFilter === 'DIVERGENTES' && (r.ativa === null || r.difQtd === 0)) return false;
      if (state.invPanelFilter === 'POSITIVAS' && (r.ativa === null || r.difQtd <= 0)) return false;
      if (state.invPanelFilter === 'NEGATIVAS' && (r.ativa === null || r.difQtd >= 0)) return false;
      if (state.invPanelFilter === 'OK' && (r.ativa === null || r.difQtd !== 0)) return false;

      if (terms.length > 0 && !terms.every(t => r.searchIndex.includes(t))) return false;
      return true;
    });

    // 3. Ordenação clicável pelas colunas
    const col = state.invSortCol;
    const dir = state.invSortDir === 'asc' ? 1 : -1;

    rows.sort((a, b) => {
      const va = a[col];
      const vb = b[col];
      const aNull = va === null || va === undefined || va === '';
      const bNull = vb === null || vb === undefined || vb === '';
      if (aNull && bNull) return a.codigo.localeCompare(b.codigo);
      if (aNull) return 1;
      if (bNull) return -1;

      if (typeof va === 'number' && typeof vb === 'number') {
        return (va - vb) * dir;
      }
      return String(va).localeCompare(String(vb), 'pt-BR', { numeric: true }) * dir;
    });

    // Atualiza setas dos cabeçalhos
    document.querySelectorAll('#inv-table thead th.sortable').forEach(th => {
      const isCol = th.dataset.sort === col;
      th.classList.toggle('sorted-active', isCol);
      const ind = th.querySelector('.sort-ind');
      if (ind) {
        ind.textContent = isCol ? (state.invSortDir === 'asc' ? '▲' : '▼') : '⇅';
      }
    });

    // 4. Renderiza linhas (carrega em lotes para manter o painel leve mesmo com milhares de itens)
    const countEl = document.getElementById('inv-table-count');
    const maxRender = state.invPanelLimit || 300;
    const sliced = rows.slice(0, maxRender);
    if (countEl) {
      countEl.textContent = rows.length > maxRender
        ? `Exibindo ${maxRender} de ${rows.length} itens (use a pesquisa ou carregue mais abaixo)`
        : `${rows.length} ${rows.length === 1 ? 'item exibido' : 'itens exibidos'}`;
    }

    const tbody = document.getElementById('inv-table-body');
    if (sliced.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="11" style="text-align: center; padding: 36px 16px; color: var(--text-muted); font-weight: 600;">
            ${state.invPanelFilter === 'CONTADOS' && contados === 0
              ? 'Nenhum item contado ainda. Clique em "+ Novo Lançamento" para iniciar a bipagem.'
              : 'Nenhum item encontrado com os filtros atuais.'}
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = sliced.map(r => {
      const rowCls = r.difQtd === null ? '' : (r.difQtd > 0 ? 'row-pos' : (r.difQtd < 0 ? 'row-neg' : ''));
      const difQtdHtml = r.difQtd === null
        ? `<span class="inv-val-muted">—</span>`
        : `<span class="inv-diff-pill ${r.difQtd > 0 ? 'pos' : (r.difQtd < 0 ? 'neg' : 'ok')}">${escapeHtml(formatDiffQtyBR(r.difQtd))}</span>`;

      const difValHtml = r.difValor === null
        ? `<span class="inv-val-muted" title="${r.ativa !== null && r.valor === null ? 'Sem preço na aba VALOR' : ''}">—</span>`
        : `<span class="inv-diff-pill ${r.difValor > 0 ? 'pos' : (r.difValor < 0 ? 'neg' : 'ok')}">${escapeHtml(formatCurrencyBR(r.difValor))}</span>`;

      // Próxima contagem sugerida ao clicar em "Contar"
      const proxContagem = r.c1 === null ? 1 : (r.c2 === null ? 2 : 3);

      return `
        <tr class="${rowCls}">
          <td class="inv-td-code">${escapeHtml(r.codigo)}</td>
          <td class="inv-td-desc" title="${escapeHtml(r.descricao)}">${escapeHtml(r.descricao)}</td>
          <td class="col-center"><span class="badge badge-um">${escapeHtml(r.unidade)}</span></td>
          <td class="col-center inv-td-loc">${escapeHtml(r.localizacao)}</td>
          <td class="col-num">${r.saldo !== null ? escapeHtml(formatSaldoBR(r.saldo)) : '<span class="inv-val-muted">—</span>'}</td>
          <td class="col-num">${r.c1 !== null ? escapeHtml(formatSaldoBR(r.c1)) : '<span class="inv-val-muted">—</span>'}</td>
          <td class="col-num">${r.c2 !== null ? escapeHtml(formatSaldoBR(r.c2)) : '<span class="inv-val-muted">—</span>'}</td>
          <td class="col-num">${r.c3 !== null ? escapeHtml(formatSaldoBR(r.c3)) : '<span class="inv-val-muted">—</span>'}</td>
          <td class="col-num">${difQtdHtml}</td>
          <td class="col-num">${difValHtml}</td>
          <td class="col-center">
            <button type="button" class="inv-btn-recount" data-code="${escapeHtml(r.codigo)}" data-next="${proxContagem}" title="Lançar Contagem ${proxContagem} para este item">
              + C${proxContagem}
            </button>
          </td>
        </tr>
      `;
    }).join('');

    if (rows.length > sliced.length) {
      const restantes = rows.length - sliced.length;
      const trMore = document.createElement('tr');
      trMore.innerHTML = `
        <td colspan="11" style="text-align: center; padding: 14px;">
          <button type="button" id="btn-inv-load-more" class="inv-tool-btn" style="margin: 0 auto;">
            ⬇️ Carregar mais itens (${restantes} restantes)
          </button>
        </td>
      `;
      tbody.appendChild(trMore);
      const btnMore = trMore.querySelector('#btn-inv-load-more');
      if (btnMore) {
        btnMore.addEventListener('click', () => {
          state.invPanelLimit = (state.invPanelLimit || 300) + 300;
          renderInventoryPanel();
        });
      }
    }

    tbody.querySelectorAll('.inv-btn-recount').forEach(btn => {
      btn.addEventListener('click', () => {
        const cod = btn.dataset.code;
        const prox = parseInt(btn.dataset.next, 10) || 1;
        setInvSelectedCount(prox);
        switchInventorySubView('entry');
        const codeInput = document.getElementById('inv-item-code');
        if (codeInput) {
          codeInput.value = cod;
          updateInvItemPreview(true);
        }
      });
    });
  }

  function exportarPainelInventarioCsv() {
    const rows = buildInventoryPanelRows();
    const header = [
      'Item', 'Descricao', 'UN', 'Localizacao', 'Saldo Sistema',
      'Contagem 1', 'Contagem 2', 'Contagem 3', 'Dif Qtd', 'Preco Unitario', 'Dif Reais'
    ];
    const fmtCsvNum = (v) => (v === null || v === undefined ? '' : String(v).replace('.', ','));
    const esc = (s) => `"${String(s || '').replace(/"/g, '""')}"`;

    const lines = [header.join(';')];
    rows.forEach(r => {
      lines.push([
        `="${r.codigo}"`,
        esc(r.descricao),
        esc(r.unidade),
        esc(r.localizacao),
        fmtCsvNum(r.saldo),
        fmtCsvNum(r.c1),
        fmtCsvNum(r.c2),
        fmtCsvNum(r.c3),
        fmtCsvNum(r.difQtd),
        fmtCsvNum(r.valor),
        fmtCsvNum(r.difValor)
      ].join(';'));
    });

    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const dt = new Date().toISOString().slice(0, 10);
    a.download = `inventario_almoxarifado_cilex_${dt}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('📥 Relatório de inventário exportado (CSV/Excel)!');
  }

  // =========================================================================
  // MODO COLETOR (TELA FIXA COMPACTA 4,5" ZEBRA) + NAVEGAÇÃO POR SWIPE
  // =========================================================================
  function setCollectorStatusBox(mode, line1, line2) {
    const box = document.getElementById('col-status-box');
    const l1 = document.getElementById('col-status-line1');
    const l2 = document.getElementById('col-status-line2');
    if (!box || !l1 || !l2) return;
    box.classList.remove('is-idle', 'is-found', 'is-error', 'is-success');
    box.classList.add(mode);
    l1.textContent = line1;
    l2.textContent = line2;
  }

  function updateCollectorCodeCounter(val) {
    const counter = document.getElementById('col-code-counter');
    if (!counter) return;
    const len = val.length;
    counter.textContent = `${len}/12`;
    counter.classList.remove('valid', 'invalid');
    if (len === 12) counter.classList.add('valid');
    else if (len > 0) counter.classList.add('invalid');
  }

  function updateCollectorPreview(autoFocusQtd = false) {
    const codeInput = document.getElementById('col-item-code');
    const locInput = document.getElementById('col-localizacao');
    const depInput = document.getElementById('col-deposito');
    const clearBtn = document.getElementById('btn-col-clear-code');
    if (!codeInput) return null;

    const code = codeInput.value.replace(/\D/g, '').slice(0, 12);
    updateCollectorCodeCounter(code);
    if (clearBtn) clearBtn.style.display = code.length > 0 ? 'block' : 'none';
    if (depInput) depInput.value = 'AM';

    if (code.length < 12) {
      if (code.length === 0) {
        if (locInput) locInput.value = '';
        if (state.invLancamentos.length > 0) {
          const ult = state.invLancamentos[0];
          const countsMap = getItemCountsMap();
          const cEntry = countsMap.get(ult.codigo);
          const tot = ult.contagem === 1 ? cEntry?.c1 : (ult.contagem === 2 ? cEntry?.c2 : cEntry?.c3);
          setCollectorStatusBox(
            'is-success',
            `Último: ${ult.codigo} (C${ult.contagem}: +${formatSaldoBR(ult.quantidade)} | Tot: ${formatSaldoBR(tot)})`,
            ult.descricao || 'Pronto para próxima bipagem'
          );
        } else {
          setCollectorStatusBox('is-idle', 'Aguardando bipagem...', 'Bipe a etiqueta (12 dígitos) para puxar o item');
        }
      } else {
        setCollectorStatusBox('is-idle', `Digitando código (${code.length}/12)...`, 'Complete os 12 dígitos numéricos');
      }
      return null;
    }

    const item = findItemByCode(code);
    if (!item) {
      if (locInput) locInput.value = '';
      setCollectorStatusBox('is-error', `⚠️ Item ${code} não encontrado`, 'Verifique a etiqueta ou cadastre em + Novo Item');
      return null;
    }

    if (depInput) depInput.value = item.deposito || 'AM';
    if (locInput) {
      const hasLoc = item.localizacao && item.localizacao !== '-';
      locInput.value = hasLoc ? item.localizacao : '';
      locInput.placeholder = hasLoc ? 'Automático' : 'Sem local';
    }

    const countsMap = getItemCountsMap();
    const cEntry = countsMap.get(item.codigo);
    const c1Txt = cEntry && cEntry.c1 !== null ? formatSaldoBR(cEntry.c1) : '—';
    const c2Txt = cEntry && cEntry.c2 !== null ? formatSaldoBR(cEntry.c2) : '—';
    const c3Txt = cEntry && cEntry.c3 !== null ? formatSaldoBR(cEntry.c3) : '—';
    const saldoStr = item.saldo !== null ? formatSaldoBR(item.saldo) : '—';

    setCollectorStatusBox(
      'is-found',
      `${item.descricao}`,
      `${item.unidade} • Sist: ${saldoStr} | C1:${c1Txt} C2:${c2Txt} C3:${c3Txt}`
    );

    if (autoFocusQtd) {
      lastCollectorScanTs = Date.now();
      const qtdInput = document.getElementById('col-qtd');
      if (qtdInput) {
        qtdInput.focus();
        qtdInput.select();
      }
    }

    return item;
  }

  function resetCollectorFields(focusCode = true) {
    const codeInput = document.getElementById('col-item-code');
    const locInput = document.getElementById('col-localizacao');
    const qtdInput = document.getElementById('col-qtd');
    if (codeInput) codeInput.value = '';
    if (locInput) locInput.value = '';
    if (qtdInput) qtdInput.value = '';
    updateCollectorPreview(false);
    if (focusCode && codeInput) {
      setTimeout(() => codeInput.focus(), 40);
    }
  }

  async function submeterLancamentoColetor(e) {
    e.preventDefault();
    if (!state.isAuthenticated) return;

    const regInput = document.getElementById('col-registro');
    const codeInput = document.getElementById('col-item-code');
    const locInput = document.getElementById('col-localizacao');
    const qtdInput = document.getElementById('col-qtd');

    const registro = regInput.value.trim().toUpperCase();
    const codigo = codeInput.value.replace(/\D/g, '').trim();
    const localizacao = locInput.value.trim().toUpperCase() || '-';
    const qtd = parseSaldoValue(qtdInput.value);

    if (!registro) {
      showToast('⚠️ Preencha o campo REG (Operador).');
      regInput.focus();
      return;
    }
    if (!/^\d{12}$/.test(codigo)) {
      showToast('⚠️ Bipe ou digite um código de 12 números.');
      codeInput.focus();
      return;
    }

    const item = findItemByCode(codigo);
    if (!item) {
      showToast('⚠️ Item não encontrado.');
      codeInput.focus();
      return;
    }

    if (qtd === null || qtd < 0) {
      showToast('⚠️ Digite a quantidade contada.');
      qtdInput.focus();
      return;
    }

    syncRegistroInputs(registro);

    const now = new Date();
    const dataHora = now.toLocaleString('pt-BR', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });

    const lancamento = {
      id: `INV-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      dataHora,
      registro,
      codigo: item.codigo,
      descricao: item.descricao,
      deposito: item.deposito || 'AM',
      localizacao: localizacao !== '-' ? localizacao : item.localizacao,
      contagem: state.invSelectedCount,
      quantidade: Math.round(qtd * 10000) / 10000
    };

    // 1. Atualiza imediatamente na tela e volta o foco para bipar a próxima etiqueta
    pendingInvAdds.set(lancamento.id, lancamento);
    state.invLancamentos.unshift(lancamento);
    rebuildInventoryItems();
    saveInventoryCache();
    renderRecentLancamentos();
    resetCollectorFields(true);

    const countsMap = getItemCountsMap();
    const cEntry = countsMap.get(item.codigo);
    const acumulado = lancamento.contagem === 1 ? cEntry.c1 : (lancamento.contagem === 2 ? cEntry.c2 : cEntry.c3);
    showToast(`✅ C${lancamento.contagem}: +${formatSaldoBR(lancamento.quantidade)} (Tot: ${formatSaldoBR(acumulado)})`, 2400);

    // 2. Grava na aba INVENTARIO da planilha em segundo plano
    try {
      const res = await fetch(CONFIG.API_URL, {
        method: 'POST',
        body: JSON.stringify({
          action: 'lancar_inventario',
          ...lancamento
        })
      });
      const result = await res.json();
      if (!res.ok || (result.status !== 'sucesso' && result.result !== 'sucesso')) {
        throw new Error(result.detalhe || JSON.stringify(result));
      }
      pendingInvAdds.delete(lancamento.id);
      if (result.rev && result.prevRev && state.invRev === result.prevRev) {
        state.invRev = String(result.rev);
      } else {
        syncInventoryOnly(false);
      }
    } catch (err) {
      pendingInvAdds.delete(lancamento.id);
      state.invLancamentos = state.invLancamentos.filter(l => l.id !== lancamento.id);
      saveInventoryCache();
      renderRecentLancamentos();
      updateCollectorPreview(false);
      alert('Erro ao gravar lançamento na planilha: ' + err.message);
    }
  }

  // NAVEGAÇÃO POR DESLIZE LATERAL (SWIPE ESQUERDA / DIREITA PARA MUDAR DE TELA)
  function initSwipeScreenNavigation() {
    // Ordem circular das telas quando logado:
    // Início (Catálogo) <-> Inventário (Lançamento) <-> Painel de Controle <-> Coletor (Fixo)
    const SCREENS = [
      { key: 'catalog', label: '🏠 Início (Catálogo)' },
      { key: 'inv-entry', label: '📟 Inventário (Lançamento)' },
      { key: 'inv-panel', label: '📊 Painel de Controle' },
      { key: 'collector', label: '📟 Modo Coletor' }
    ];

    function getCurrentScreenIndex() {
      if (state.activeView === 'catalog') return 0;
      if (state.activeView === 'inventory') return state.invSubView === 'panel' ? 2 : 1;
      if (state.activeView === 'collector') return 3;
      return 0;
    }

    function navigateToScreenKey(key, label) {
      if (key === 'catalog') {
        switchMainView('catalog');
      } else if (key === 'inv-entry') {
        state.invSubView = 'entry';
        switchMainView('inventory');
        switchInventorySubView('entry');
      } else if (key === 'inv-panel') {
        state.invSubView = 'panel';
        switchMainView('inventory');
        switchInventorySubView('panel');
      } else if (key === 'collector') {
        switchMainView('collector');
      }
      showToast(label, 1400);
    }

    let touchStartX = 0;
    let touchStartY = 0;
    let touchStartTime = 0;
    let touchIgnored = false;

    function isInsideHorizontalScroller(target) {
      if (!target || !target.closest) return false;
      // Ignora deslize sobre filtros horizontais, tabela larga ou carrossel de fotos duplas
      if (
        target.closest('.filter-categories-container') ||
        target.closest('.inv-panel-filters') ||
        target.closest('.inv-table-responsive') ||
        target.closest('.inv-tabs-group')
      ) {
        return true;
      }
      const media = target.closest('.card-media-wrapper');
      if (media && media.scrollWidth > media.clientWidth + 4) {
        return true;
      }
      return false;
    }

    document.addEventListener('touchstart', (e) => {
      if (!state.isAuthenticated || e.touches.length !== 1) {
        touchIgnored = true;
        return;
      }
      // Não troca de tela se algum modal estiver aberto
      if (document.querySelector('.cloud-upload-overlay.active')) {
        touchIgnored = true;
        return;
      }
      if (isInsideHorizontalScroller(e.target)) {
        touchIgnored = true;
        return;
      }
      touchIgnored = false;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      touchStartTime = Date.now();
    }, { passive: true });

    document.addEventListener('touchend', (e) => {
      if (touchIgnored || !state.isAuthenticated || !e.changedTouches || e.changedTouches.length !== 1) return;

      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      const elapsed = Date.now() - touchStartTime;

      // Exige gesto horizontal claro (>= 65px, majoritariamente horizontal e rápido)
      if (elapsed > 700 || Math.abs(dx) < 65 || Math.abs(dx) < Math.abs(dy) * 1.6) {
        return;
      }

      const currentIdx = getCurrentScreenIndex();
      // Dedo para a esquerda (dx < 0) avança para a próxima tela; dedo para a direita (dx > 0) volta
      const nextIdx = dx < 0
        ? (currentIdx + 1) % SCREENS.length
        : (currentIdx - 1 + SCREENS.length) % SCREENS.length;

      const targetScreen = SCREENS[nextIdx];
      navigateToScreenKey(targetScreen.key, targetScreen.label);
    }, { passive: true });
  }

  // INICIALIZAÇÃO DE EVENTOS DOS MODAIS
  document.addEventListener('DOMContentLoaded', () => {
    // Modal Dica Câmera
    const btnCancelCam = document.getElementById('btnCancelCamera');
    const btnConfirmCam = document.getElementById('btnConfirmCamera');
    if (btnCancelCam) btnCancelCam.addEventListener('click', () => {
      document.getElementById('cameraTipModal').classList.remove('active');
      acaoDeCameraPendente = null;
    });
    if (btnConfirmCam) btnConfirmCam.addEventListener('click', () => {
      document.getElementById('cameraTipModal').classList.remove('active');
      if (acaoDeCameraPendente) acaoDeCameraPendente();
      acaoDeCameraPendente = null;
    });

    // Modal Excluir Foto
    document.getElementById('btnDeletePhoto1').addEventListener('click', () => executarExclusaoFoto(1));
    document.getElementById('btnDeletePhoto2').addEventListener('click', () => executarExclusaoFoto(2));
    document.getElementById('btnCancelDelete').addEventListener('click', () => {
      document.getElementById('deletePhotoModal').classList.remove('active');
      itemParaExcluir = null;
      cardParaExcluir = null;
    });

    // Modal Editar Localização
    document.getElementById('btnCancelLocation').addEventListener('click', () => {
      document.getElementById('editLocationModal').classList.remove('active');
      itemParaEditarLocal = null;
      cardParaEditarLocal = null;
    });
    document.getElementById('editLocationForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = document.getElementById('editLocationInput').value;
      salvarNovaLocalizacao(val);
    });

    // Modal Editar Família
    document.getElementById('btnCancelFamily').addEventListener('click', () => {
      document.getElementById('editFamilyModal').classList.remove('active');
      itemParaEditarFamilia = null;
      cardParaEditarFamilia = null;
    });
    document.getElementById('editFamilyForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = document.getElementById('editFamilySelect').value;
      salvarNovaFamilia(val);
    });

    // Modal Editar Unidade de Medida
    document.getElementById('btnCancelUnit').addEventListener('click', () => {
      document.getElementById('editUnitModal').classList.remove('active');
      itemParaEditarUnidade = null;
      cardParaEditarUnidade = null;
    });
    document.getElementById('editUnitForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = document.getElementById('editUnitSelect').value;
      salvarNovaUnidade(val);
    });

    // Modal Confirmar Exclusão de Item
    document.getElementById('btnConfirmDeleteItem').addEventListener('click', executarExclusaoItem);
    document.getElementById('btnCancelDeleteItem').addEventListener('click', () => {
      document.getElementById('deleteItemModal').classList.remove('active');
      itemParaExcluirDefinitivo = null;
    });

    // Modal Gerenciar FDS (Abrir / Alterar / Excluir PDF)
    document.getElementById('btnOpenFdsPdf').addEventListener('click', () => {
      if (itemFdsAtual && itemFdsAtual.fds) {
        window.open(itemFdsAtual.fds, '_blank', 'noopener,noreferrer');
      }
      document.getElementById('fdsActionModal').classList.remove('active');
      itemFdsAtual = null;
      cardFdsAtual = null;
    });
    document.getElementById('btnReplaceFdsPdf').addEventListener('click', () => {
      const targetItem = itemFdsAtual;
      const targetCard = cardFdsAtual;
      document.getElementById('fdsActionModal').classList.remove('active');
      itemFdsAtual = null;
      cardFdsAtual = null;
      if (targetItem && targetCard) {
        selecionarEEnviarFds(targetItem, targetCard);
      }
    });
    document.getElementById('btnDeleteFdsPdf').addEventListener('click', excluirFdsAtual);
    document.getElementById('btnCancelFdsModal').addEventListener('click', () => {
      document.getElementById('fdsActionModal').classList.remove('active');
      itemFdsAtual = null;
      cardFdsAtual = null;
    });

    // Modal Ajuda Instalação
    const btnCloseInstall = document.getElementById('btnCloseInstallHelp');
    if (btnCloseInstall) btnCloseInstall.addEventListener('click', () => {
      document.getElementById('installHelpModal').classList.remove('active');
    });

    // Dock Inferior (3 botões: Início, + Novo Item, Inventário)
    if (DOM.navBtnHome) {
      DOM.navBtnHome.addEventListener('click', () => switchMainView('catalog'));
    }
    if (DOM.navBtnAdd) {
      DOM.navBtnAdd.addEventListener('click', abrirModalAdicionarItem);
    }
    if (DOM.navBtnInventory) {
      DOM.navBtnInventory.addEventListener('click', () => switchMainView('inventory'));
    }
    if (DOM.navBtnCollector) {
      DOM.navBtnCollector.addEventListener('click', () => switchMainView('collector'));
    }

    // Subtelas do Inventário (+ Novo Lançamento | Painel de Controle | Coletor)
    document.getElementById('btn-inv-tab-entry').addEventListener('click', () => switchInventorySubView('entry'));
    document.getElementById('btn-inv-tab-panel').addEventListener('click', () => switchInventorySubView('panel'));
    const btnInvCollector = document.getElementById('btn-inv-open-collector');
    if (btnInvCollector) {
      btnInvCollector.addEventListener('click', () => switchMainView('collector'));
    }

    // Eventos da Tela Fixa do Modo Coletor
    const colRegInput = document.getElementById('col-registro');
    const invRegInput = document.getElementById('inv-registro');
    const savedRegInit = localStorage.getItem(CONFIG.INV_REGISTRO_KEY);
    if (savedRegInit) {
      syncRegistroInputs(savedRegInit);
    }
    if (colRegInput) {
      colRegInput.addEventListener('change', () => syncRegistroInputs(colRegInput.value));
      colRegInput.addEventListener('blur', () => syncRegistroInputs(colRegInput.value));
      colRegInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          syncRegistroInputs(colRegInput.value);
          const colCode = document.getElementById('col-item-code');
          if (colCode) colCode.focus();
        }
      });
    }
    if (invRegInput) {
      invRegInput.addEventListener('change', () => syncRegistroInputs(invRegInput.value));
    }

    document.querySelectorAll('.col-count-pill').forEach(btn => {
      btn.addEventListener('click', () => setInvSelectedCount(parseInt(btn.dataset.count, 10) || 1));
    });

    const colCodeInput = document.getElementById('col-item-code');
    if (colCodeInput) {
      colCodeInput.addEventListener('input', (e) => {
        const onlyDigits = e.target.value.replace(/\D/g, '').slice(0, 12);
        if (e.target.value !== onlyDigits) e.target.value = onlyDigits;
        updateCollectorPreview(onlyDigits.length === 12);
      });
      colCodeInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const item = updateCollectorPreview(true);
          if (!item && colCodeInput.value.length > 0) {
            showToast('⚠️ Código inválido ou não encontrado.');
          }
        }
      });
    }

    // Proteção contra Enter automático enviado pelo leitor logo após os 12 dígitos
    const colQtdInput = document.getElementById('col-qtd');
    if (colQtdInput) {
      colQtdInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (!colQtdInput.value.trim() || Date.now() - lastCollectorScanTs < 350)) {
          e.preventDefault();
        }
      });
    }
    const invQtdInput = document.getElementById('inv-qtd');
    if (invQtdInput) {
      invQtdInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (!invQtdInput.value.trim() || Date.now() - lastInvScanTs < 350)) {
          e.preventDefault();
        }
      });
    }

    document.getElementById('btn-col-clear-code').addEventListener('click', () => resetCollectorFields(true));
    document.getElementById('colEntryForm').addEventListener('submit', submeterLancamentoColetor);
    document.getElementById('btn-col-reset').addEventListener('click', () => resetCollectorFields(true));
    document.getElementById('btn-col-exit').addEventListener('click', () => {
      state.invSubView = 'entry';
      switchMainView('inventory');
      switchInventorySubView('entry');
    });
    document.getElementById('btn-col-go-panel').addEventListener('click', () => {
      state.invSubView = 'panel';
      switchMainView('inventory');
      switchInventorySubView('panel');
    });
    document.getElementById('btn-col-go-home').addEventListener('click', () => switchMainView('catalog'));

    initSwipeScreenNavigation();
    document.getElementById('btn-inv-export').addEventListener('click', exportarPainelInventarioCsv);
    document.getElementById('btn-inv-clear-all').addEventListener('click', limparTodoInventario);

    // Restaura Registro salvo do operador no Inventário
    const savedReg = localStorage.getItem(CONFIG.INV_REGISTRO_KEY);
    if (savedReg) {
      document.getElementById('inv-registro').value = savedReg;
    }

    // Seletor Contagem 1 / 2 / 3
    document.querySelectorAll('.inv-count-pill').forEach(btn => {
      btn.addEventListener('click', () => setInvSelectedCount(parseInt(btn.dataset.count, 10) || 1));
    });

    // Campo de Bipagem / Digitação do Item (12 dígitos)
    const invCodeInput = document.getElementById('inv-item-code');
    invCodeInput.addEventListener('input', (e) => {
      const onlyDigits = e.target.value.replace(/\D/g, '').slice(0, 12);
      if (e.target.value !== onlyDigits) e.target.value = onlyDigits;
      updateInvItemPreview(onlyDigits.length === 12);
    });
    invCodeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const item = updateInvItemPreview(true);
        if (!item && invCodeInput.value.length > 0) {
          showToast('⚠️ Código inválido ou não encontrado no catálogo.');
        }
      }
    });
    document.getElementById('btn-inv-clear-code').addEventListener('click', () => resetInvEntryFields(true));

    // Form de Lançamento de Inventário
    document.getElementById('invEntryForm').addEventListener('submit', submeterLancamentoInventario);
    document.getElementById('btn-inv-reset').addEventListener('click', () => resetInvEntryFields(true));

    // Pesquisa e Filtros do Painel de Controle
    const invSearchInp = document.getElementById('inv-panel-search');
    const invSearchClr = document.getElementById('inv-panel-search-clear');
    let invSearchT;
    invSearchInp.addEventListener('input', (e) => {
      clearTimeout(invSearchT);
      invSearchT = setTimeout(() => {
        state.invPanelSearch = e.target.value;
        state.invPanelLimit = 300;
        invSearchClr.style.display = state.invPanelSearch ? 'block' : 'none';
        renderInventoryPanel();
      }, 150);
    });
    invSearchClr.addEventListener('click', () => {
      invSearchInp.value = '';
      state.invPanelSearch = '';
      invSearchClr.style.display = 'none';
      renderInventoryPanel();
    });

    document.querySelectorAll('.inv-filter-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        state.invPanelFilter = btn.dataset.filter;
        state.invPanelLimit = 300;
        document.querySelectorAll('.inv-filter-pill').forEach(b => b.classList.toggle('active', b === btn));
        renderInventoryPanel();
      });
    });

    // Ordenação clicável nas colunas da tabela do Painel de Controle
    document.querySelectorAll('#inv-table thead th.sortable').forEach(th => {
      th.addEventListener('click', () => {
        const col = th.dataset.sort;
        if (state.invSortCol === col) {
          state.invSortDir = state.invSortDir === 'asc' ? 'desc' : 'asc';
        } else {
          state.invSortCol = col;
          state.invSortDir = (col === 'difValor' || col === 'difQtd' || col === 'saldo' || col === 'c1' || col === 'c2' || col === 'c3') ? 'asc' : 'asc';
        }
        renderInventoryPanel();
      });
    });
    document.getElementById('btnCancelAddItem').addEventListener('click', () => {
      document.getElementById('addItemModal').classList.remove('active');
      resetNewItemPhoto();
    });
    document.getElementById('addItemForm').addEventListener('submit', submeterNovoItem);

    // Trava o campo CÓDIGO para aceitar somente números e no máximo 12 dígitos
    const inputCod = document.getElementById('newItemCodigo');
    inputCod.addEventListener('input', (e) => {
      const onlyDigits = e.target.value.replace(/\D/g, '').slice(0, 12);
      if (e.target.value !== onlyDigits) e.target.value = onlyDigits;
      updateCodigoCounter(onlyDigits);
      document.getElementById('addItemErrorMsg').style.display = 'none';
    });

    // Botão Foto Opcional no Modal de Novo Item
    const btnOptPhoto = document.getElementById('btnNewItemPhoto');
    const inpOptPhoto = document.getElementById('newItemPhotoInput');
    btnOptPhoto.addEventListener('click', () => inpOptPhoto.click());
    inpOptPhoto.addEventListener('change', async () => {
      const file = inpOptPhoto.files[0];
      if (!file) return;
      try {
        btnOptPhoto.textContent = '⏳ Otimizando foto...';
        btnOptPhoto.disabled = true;
        const { b64 } = await compressImageFile(file);
        novaFotoBase64 = b64;
        document.getElementById('newItemPhotoThumb').src = b64;
        document.getElementById('newItemPhotoName').textContent = file.name || 'foto.jpg';
        document.getElementById('newItemPhotoPreviewWrap').style.display = 'flex';
        btnOptPhoto.textContent = '🔄 Trocar Foto (Opcional)';
      } catch (err) {
        alert('Erro ao carregar foto: ' + err.message);
        resetNewItemPhoto();
      } finally {
        btnOptPhoto.disabled = false;
      }
    });
    document.getElementById('btnRemoveNewItemPhoto').addEventListener('click', resetNewItemPhoto);

    ensureLiveSyncButton();

    // Ao voltar para a aba ou desbloquear a tela do coletor/PC, sincroniza imediatamente
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && (state.activeView === 'inventory' || state.activeView === 'collector')) {
        syncInventoryOnly(false);
      }
    });
    window.addEventListener('focus', () => {
      if (state.activeView === 'inventory' || state.activeView === 'collector') {
        syncInventoryOnly(false);
      }
    });

    initPwaInstall();
    initAuth();
    initTheme();
    fetchCatalogFromApi();
  });
})();
