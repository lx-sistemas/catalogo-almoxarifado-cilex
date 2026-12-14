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
    STORAGE_CACHE_KEY: 'catalogo_estoque_api_cache_v33',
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
    isAuthenticated: localStorage.getItem(CONFIG.AUTH_STORAGE_KEY) === 'true'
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

  const DOM = {
    html: document.documentElement,
    searchInput: document.getElementById('search-input'),
    searchClearBtn: document.getElementById('search-clear-btn'),
    btnSyncApi: document.getElementById('btn-sync-api'),
    btnAuthToggle: document.getElementById('btn-auth-toggle'),
    btnInstallApp: document.getElementById('btn-install-app'),
    btnFabAddItem: document.getElementById('btn-fab-add-item'),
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
        saldo: i.saldo !== undefined ? i.saldo : null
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
    if (DOM.btnFabAddItem) {
      DOM.btnFabAddItem.style.display = state.isAuthenticated ? 'inline-flex' : 'none';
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
      const res = await fetch(`${CONFIG.API_URL}?t=${Date.now()}${nocacheParam}`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data) && data.length) {
          localStorage.setItem(CONFIG.STORAGE_CACHE_KEY, JSON.stringify(data));
          processRawItems(data);
        }
      }
    } catch (e) {
      console.warn('Conexão instável. Mantendo dados locais.');
    } finally {
      showLoading(false);
    }
  }

  DOM.btnSyncApi.onclick = () => {
    showToast('🔄 Atualizando dados do catálogo...');
    localStorage.removeItem(CONFIG.STORAGE_CACHE_KEY);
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
      searchIndex: normalizeString(`${i.codigo} ${i.descricao} ${i.familia} ${i.localizacao}`)
    })).filter(i => i.codigo || i.descricao);

    extractFamiliesAndUnits();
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

    // Botão Flutuante e Modal Adicionar Novo Item
    if (DOM.btnFabAddItem) {
      DOM.btnFabAddItem.addEventListener('click', abrirModalAdicionarItem);
    }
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

    initPwaInstall();
    initAuth();
    initTheme();
    fetchCatalogFromApi();
  });
})();
