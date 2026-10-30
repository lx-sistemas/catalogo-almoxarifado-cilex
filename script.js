(() => {
  'use strict';

  const CONFIG = {
    API_URL: 'https://script.google.com/macros/s/AKfycbwiWoLsxOemc1dtwOwsn5YdPdU11Mp8YZMjFjRKh0ms1eNlkIFSUyzc9y-zkhiCxyUq/exec',
    PIN_CORRETO: '8486',
    BATCH_SIZE: 50,
    MAX_IMAGE_DIMENSION: 1600,
    IMAGE_JPEG_QUALITY: 0.9,
    STORAGE_CACHE_KEY: 'catalogo_estoque_api_cache_v28',
    THEME_STORAGE_KEY: 'catalogo_estoque_theme',
    IMAGE_EXTENSIONS: ['jpg', 'png', 'jpeg', 'webp', 'jfif', 'avif', 'gif'],
    SCROLL_STEP: 260,

    // CONTROLE DA SENSIBILIDADE DO CABEÇALHO
    SCROLL_THRESHOLD: 35,
    SCROLL_HIDE_DISTANCE: 16,
    SCROLL_SHOW_DISTANCE: 12,
    SCROLL_TRANSITION_GUARD: 260
  };

  const state = {
    allItems: [],
    filteredItems: [],
    displayedCount: 0,
    families: [],
    selectedFamily: 'TODOS',
    searchQuery: '',
    currentTheme: 'light',
    isLoading: false
  };

  let acaoDeCameraPendente = null;
  let searchTimeout = null;
  let lastScrollY = window.scrollY;
  let scrollTicking = false;
  let accumulatedScroll = 0;
  let headerTransitionUntil = 0;

  const DOM = {
    html: document.documentElement,
    body: document.body,
    searchInput: document.getElementById('search-input'),
    searchClearBtn: document.getElementById('search-clear-btn'),
    btnSyncApi: document.getElementById('btn-sync-api'),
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
    return str
      ? String(str).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
      : '';
  }

  function escapeHtml(str) {
    return str
      ? String(str)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#039;')
      : '';
  }

  function showToast(msg, dur = 3500) {
    if (!DOM.toast) return;
    DOM.toast.textContent = msg;
    DOM.toast.classList.add('show');
    clearTimeout(DOM.toast._t);
    DOM.toast._t = setTimeout(() => DOM.toast.classList.remove('show'), dur);
  }

  // ==========================================================
  // CABEÇALHO INTELIGENTE
  // ==========================================================

  function updateHeaderOnScroll() {
    const currentScrollY = Math.max(0, window.scrollY || 0);
    const difference = currentScrollY - lastScrollY;
    const now = Date.now();

    if (now < headerTransitionUntil) {
      lastScrollY = currentScrollY;
      accumulatedScroll = 0;
      scrollTicking = false;
      return;
    }

    if (Math.abs(difference) < 1) {
      scrollTicking = false;
      return;
    }

    const movingDown = difference > 0;
    const alreadyHidden = DOM.body.classList.contains('scrolled-down');

    if (currentScrollY <= 15) {
      if (alreadyHidden) {
        setHeaderCollapsed(false, currentScrollY);
      } else {
        lastScrollY = currentScrollY;
        accumulatedScroll = 0;
      }

      scrollTicking = false;
      return;
    }

    if (movingDown && !alreadyHidden && currentScrollY > CONFIG.SCROLL_THRESHOLD) {
      accumulatedScroll = Math.max(0, accumulatedScroll) + difference;

      if (accumulatedScroll >= CONFIG.SCROLL_HIDE_DISTANCE) {
        setHeaderCollapsed(true, currentScrollY);
      }

    } else if (!movingDown && alreadyHidden) {
      accumulatedScroll = Math.min(0, accumulatedScroll) + difference;

      if (Math.abs(accumulatedScroll) >= CONFIG.SCROLL_SHOW_DISTANCE) {
        setHeaderCollapsed(false, currentScrollY);
      }

    } else {
      accumulatedScroll = 0;
    }

    lastScrollY = currentScrollY;
    scrollTicking = false;
  }

  function setHeaderCollapsed(collapsed, currentScrollY) {
    const alreadyCollapsed = DOM.body.classList.contains('scrolled-down');

    if (collapsed === alreadyCollapsed) return;

    DOM.body.classList.toggle('scrolled-down', collapsed);

    accumulatedScroll = 0;
    lastScrollY = currentScrollY;

    headerTransitionUntil = Date.now() + CONFIG.SCROLL_TRANSITION_GUARD;
  }

  window.addEventListener('scroll', () => {
    if (!scrollTicking) {
      window.requestAnimationFrame(updateHeaderOnScroll);
      scrollTicking = true;
    }
  }, { passive: true });

  // ==========================================================
  // TEMA CLARO E ESCURO
  // ==========================================================

  function applyTheme(theme) {
    state.currentTheme = theme;

    if (theme === 'dark') {
      DOM.html.setAttribute('data-theme', 'dark');
      DOM.html.classList.add('dark-mode');

      if (DOM.themeIcon) DOM.themeIcon.textContent = '☀️';

    } else {
      DOM.html.removeAttribute('data-theme');
      DOM.html.classList.remove('dark-mode');

      if (DOM.themeIcon) DOM.themeIcon.textContent = '🌙';
    }

    localStorage.setItem(CONFIG.THEME_STORAGE_KEY, theme);
  }

  function initTheme() {
    const saved = localStorage.getItem(CONFIG.THEME_STORAGE_KEY);

    const prefersDark = window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;

    applyTheme(saved || (prefersDark ? 'dark' : 'light'));

    if (DOM.themeToggleBtn) {
      DOM.themeToggleBtn.addEventListener('click', () => {
        applyTheme(state.currentTheme === 'dark' ? 'light' : 'dark');
      });
    }
  }

  // ==========================================================
  // CARREGAMENTO
  // ==========================================================

  function showLoading(show) {
    if (!DOM.loadingState || !DOM.productsGrid || !DOM.emptyState) return;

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

      } catch (error) {
        console.warn('Não foi possível ler o cache local:', error);
      }
    }

    if (!hasCache || forceRefresh) showLoading(true);

    try {
      const response = await fetch(
        `${CONFIG.API_URL}?t=${Date.now()}`,
        { cache: 'no-store' }
      );

      if (!response.ok) throw new Error(`Erro HTTP ${response.status}`);

      const data = await response.json();

      if (Array.isArray(data) && data.length) {
        localStorage.setItem(CONFIG.STORAGE_CACHE_KEY, JSON.stringify(data));
        processRawItems(data);

      } else if (Array.isArray(data)) {
        processRawItems(data);
      }

    } catch (error) {
      console.warn('Conexão instável. Mantendo os dados locais.', error);

      if (!hasCache) {
        showToast('Não foi possível carregar o catálogo. Verifique a conexão.');
      }

    } finally {
      showLoading(false);
    }
  }

  if (DOM.btnSyncApi) {
    DOM.btnSyncApi.addEventListener('click', () => {
      showToast('Atualizando os dados...');
      localStorage.removeItem(CONFIG.STORAGE_CACHE_KEY);
      fetchCatalogFromApi(true);
    });
  }

  // ==========================================================
  // PROCESSAMENTO DOS PRODUTOS
  // ==========================================================

  function processRawItems(raw) {
    if (!Array.isArray(raw)) return;

    state.allItems = raw.map((item, index) => ({
      id: index,
      codigo: String(item.codigo || item.CÓDIGO || '').trim(),
      familia: String(item.familia || 'GERAL').trim(),
      descricao: String(item.descricao || '').trim(),
      unidade: String(item.unidade || 'UN').trim(),
      localizacao: String(item.localizacao || '-').trim(),
      foto: String(item.foto || '').trim(),
      foto2: String(item.foto2 || '').trim(),

      searchIndex: normalizeString(
        `${item.codigo || item.CÓDIGO || ''} ${item.descricao || ''} ${item.familia || ''} ${item.localizacao || ''}`
      )

    })).filter(item => item.codigo || item.descricao);

    extractFamilies();
    renderCategories();
    applyFilters();
  }

  function extractFamilies() {
    const families = new Set();

    state.allItems.forEach(item => {
      if (item.familia) families.add(item.familia);
    });

    state.families = Array.from(families).sort(
      (a, b) => a.localeCompare(b, 'pt-BR')
    );
  }

  // ==========================================================
  // FILTROS DE CATEGORIA
  // ==========================================================

  function updateCarouselArrows() {
    if (!DOM.filterCategories || !DOM.btnScrollLeft || !DOM.btnScrollRight) return;

    const scrollLeft = DOM.filterCategories.scrollLeft;

    const maxScroll = Math.max(
      0,
      DOM.filterCategories.scrollWidth - DOM.filterCategories.clientWidth
    );

    DOM.btnScrollLeft.classList.toggle('is-hidden', scrollLeft <= 2);
    DOM.btnScrollRight.classList.toggle('is-hidden', scrollLeft >= maxScroll - 2);
  }

  function renderCategories() {
    if (!DOM.filterCategories) return;

    DOM.filterCategories.innerHTML = '';

    const createFilterButton = (family, label) => {
      const button = document.createElement('button');

      button.type = 'button';

      button.className =
        `filter-btn ${state.selectedFamily === family ? 'active' : ''}`;

      button.textContent = label;

      button.onclick = () => {
        state.selectedFamily = family;

        renderCategories();
        applyFilters();

        window.scrollTo({
          top: 0,
          behavior: 'smooth'
        });
      };

      return button;
    };

    DOM.filterCategories.appendChild(
      createFilterButton('TODOS', 'TODOS')
    );

    state.families.forEach(family => {
      DOM.filterCategories.appendChild(
        createFilterButton(family, family)
      );
    });

    setTimeout(updateCarouselArrows, 100);
  }

  if (DOM.filterCategories) {
    DOM.filterCategories.addEventListener(
      'scroll',
      updateCarouselArrows,
      { passive: true }
    );
  }

  window.addEventListener('resize', updateCarouselArrows);

  if (DOM.btnScrollLeft) {
    DOM.btnScrollLeft.onclick = () => {
      DOM.filterCategories.scrollBy({
        left: -CONFIG.SCROLL_STEP,
        behavior: 'smooth'
      });
    };
  }

  if (DOM.btnScrollRight) {
    DOM.btnScrollRight.onclick = () => {
      DOM.filterCategories.scrollBy({
        left: CONFIG.SCROLL_STEP,
        behavior: 'smooth'
      });
    };
  }

  // ==========================================================
  // PESQUISA
  // ==========================================================

  if (DOM.searchInput) {
    DOM.searchInput.addEventListener('input', event => {
      clearTimeout(searchTimeout);

      searchTimeout = setTimeout(() => {
        state.searchQuery = event.target.value;

        if (DOM.searchClearBtn) {
          DOM.searchClearBtn.style.display =
            state.searchQuery ? 'block' : 'none';
        }

        applyFilters();

        window.scrollTo({
          top: 0,
          behavior: 'smooth'
        });

      }, 150);
    });
  }

  if (DOM.searchClearBtn) {
    DOM.searchClearBtn.onclick = () => {
      DOM.searchInput.value = '';
      state.searchQuery = '';

      DOM.searchClearBtn.style.display = 'none';

      applyFilters();

      window.scrollTo({
        top: 0,
        behavior: 'smooth'
      });
    };
  }

  // ==========================================================
  // APLICAÇÃO DOS FILTROS
  // ==========================================================

  function applyFilters() {
    const terms = state.searchQuery
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(normalizeString);

    state.filteredItems = state.allItems.filter(item => {
      if (
        state.selectedFamily !== 'TODOS' &&
        item.familia !== state.selectedFamily
      ) {
        return false;
      }

      if (
        terms.length > 0 &&
        !terms.every(term => item.searchIndex.includes(term))
      ) {
        return false;
      }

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

  // ==========================================================
  // RENDERIZAÇÃO EM LOTES
  // ==========================================================

  function renderBatch() {
    const max = Math.min(
      state.displayedCount + CONFIG.BATCH_SIZE,
      state.filteredItems.length
    );

    if (state.displayedCount >= max) return;

    const fragment = document.createDocumentFragment();

    for (let i = state.displayedCount; i < max; i++) {
      fragment.appendChild(createCard(state.filteredItems[i]));
    }

    DOM.productsGrid.appendChild(fragment);

    state.displayedCount = max;

    DOM.scrollSentinel.style.display =
      max < state.filteredItems.length ? 'block' : 'none';

    updateCounter();
  }

  if (DOM.scrollSentinel) {
    DOM.scrollSentinel.onclick = renderBatch;

    new IntersectionObserver(entries => {
      if (entries[0].isIntersecting) {
        renderBatch();
      }
    }, {
      rootMargin: '300px'
    }).observe(DOM.scrollSentinel);
  }

  function updateCounter() {
    if (!DOM.itemsCounter) return;

    DOM.itemsCounter.innerHTML =
      `<span class="counter-num">${state.displayedCount}</span> / ${state.filteredItems.length}`;
  }

  // ==========================================================
  // CRIAÇÃO DOS CARDS
  // ==========================================================

  function createCard(item) {
    const card = document.createElement('article');

    card.className = 'product-card';
    card.dataset.codigo = item.codigo;

    const hasPhotoData = Boolean(item.foto);

    const imgSrc1 = hasPhotoData
      ? item.foto
      : `${encodeURIComponent(item.codigo)}.${CONFIG.IMAGE_EXTENSIONS[0]}`;

    const imgSrc2 = item.foto2
      ? item.foto2
      : `${encodeURIComponent(item.codigo)}_2.${CONFIG.IMAGE_EXTENSIONS[0]}`;

    card.dataset.hasPhoto1 =
      hasPhotoData ? 'true' : 'false';

    card.dataset.hasPhoto2 =
      item.foto2 ? 'true' : 'false';

    card.innerHTML = `
      <div class="card-media-wrapper" title="Deslize para os lados para alternar fotos">

        <div class="card-image-container container-1">
          <div class="image-placeholder ph-1">
            <div class="spinner-small"></div>
          </div>

          <img
            class="card-image img-1"
            src="${imgSrc1}"
            alt="${escapeHtml(item.descricao)}"
            style="opacity:0;"
            data-ext-index="0"
            data-has-api="${hasPhotoData}"
          >
        </div>

        <div class="card-image-container container-2" style="display:none;">

          <div class="image-placeholder ph-2" style="display:none;">
            <div class="spinner-small"></div>
          </div>

          <img
            class="card-image img-2"
            src="${imgSrc2}"
            alt="${escapeHtml(item.descricao)} (Detalhe)"
            style="display:none; opacity:0;"
            data-ext-index="0"
          >
        </div>

        <div class="photo-dots"
          style="display:none; position:absolute; bottom:8px; left:50%; transform:translateX(-50%); gap:6px; z-index:10;">

          <div class="dot dot-1"
            style="width:8px;height:8px;border-radius:50%;background:#fff;box-shadow:0 0 4px rgba(0,0,0,.6);">
          </div>

          <div class="dot dot-2"
            style="width:8px;height:8px;border-radius:50%;background:rgba(255,255,255,.4);box-shadow:0 0 4px rgba(0,0,0,.6);">
          </div>

        </div>
      </div>

      <div class="card-body">

        <div class="card-badges">
          <span class="badge badge-family">${escapeHtml(item.familia)}</span>
          <span class="badge badge-um">${escapeHtml(item.unidade)}</span>
        </div>

        <h3 class="card-title-desc" title="${escapeHtml(item.descricao)}">
          ${escapeHtml(item.descricao)}
        </h3>

        <div class="card-metadata">
          <div class="meta-box meta-box-codigo">
            Cód: ${escapeHtml(item.codigo)}
          </div>

          <div class="meta-box meta-box-local">
            📍 ${escapeHtml(item.localizacao)}
          </div>
        </div>

        <div class="card-actions-container"
          style="display:flex;gap:8px;width:100%;">
        </div>

      </div>
    `;

    const img1 = card.querySelector('.img-1');
    const img2 = card.querySelector('.img-2');
    const ph1 = card.querySelector('.ph-1');
    const container2 = card.querySelector('.container-2');
    const wrapper = card.querySelector('.card-media-wrapper');
    const dots = card.querySelector('.photo-dots');
    const dot1 = card.querySelector('.dot-1');
    const dot2 = card.querySelector('.dot-2');
    const containerBtn = card.querySelector('.card-actions-container');

    // ========================================================
    // ATUALIZAÇÃO DE VISIBILIDADE E BOTÕES
    // ========================================================

    card.updateVisibility = function () {
      const has1 = card.dataset.hasPhoto1 === 'true';
      const has2 = card.dataset.hasPhoto2 === 'true';

      if (has1 && has2) {
        dots.style.display = 'flex';
        container2.style.display = 'flex';
        img2.style.display = 'block';

      } else {
        dots.style.display = 'none';
        container2.style.display = 'none';
      }

      if (!has1 && !has2) {
        img1.style.display = 'none';
        ph1.style.display = 'flex';

        ph1.innerHTML = `
          <div class="no-photo-content">
            <svg width="36" height="36" viewBox="0 0 24 24"
              fill="none" stroke="currentColor"
              stroke-width="1.5" stroke-linecap="round"
              stroke-linejoin="round">

              <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
              <circle cx="8.5" cy="8.5" r="1.5"></circle>
              <polyline points="21 15 16 10 5 21"></polyline>

            </svg>

            <span>Sem foto</span>
          </div>
        `;

      } else {
        ph1.style.display = 'none';

        if (has1) {
          img1.style.display = 'block';
        }
      }

      if (!has1 && !has2) {
        containerBtn.innerHTML = `
          <button type="button" class="whatsapp-action-btn btn-p1">
            📸 Adicionar foto
          </button>
        `;

      } else if (has1 && !has2) {
        containerBtn.innerHTML = `
          <button type="button" class="btn-secundario btn-p1">
            Alterar foto 1
          </button>

          <button type="button" class="whatsapp-action-btn btn-p2">
            📸 Adicionar foto 2
          </button>
        `;

      } else if (!has1 && has2) {
        containerBtn.innerHTML = `
          <button type="button" class="whatsapp-action-btn btn-p1">
            📸 Adicionar foto 1
          </button>

          <button type="button" class="btn-secundario btn-p2">
            Alterar foto 2
          </button>
        `;

      } else {
        containerBtn.innerHTML = `
          <button type="button" class="btn-secundario btn-p1">
            Alterar foto 1
          </button>

          <button type="button" class="btn-secundario btn-p2">
            Alterar foto 2
          </button>
        `;
      }

      const button1 = containerBtn.querySelector('.btn-p1');
      const button2 = containerBtn.querySelector('.btn-p2');

      if (button1) {
        button1.onclick = event => {
          event.stopPropagation();
          handleUpload(item, card, button1, 1);
        };
      }

      if (button2) {
        button2.onclick = event => {
          event.stopPropagation();
          handleUpload(item, card, button2, 2);
        };
      }
    };

    // ========================================================
    // SWIPE ENTRE FOTOS
    // ========================================================

    wrapper.addEventListener('scroll', () => {
      if (
        card.dataset.hasPhoto1 !== 'true' ||
        card.dataset.hasPhoto2 !== 'true'
      ) return;

      const secondPhotoActive =
        wrapper.scrollLeft > wrapper.clientWidth / 2;

      dot1.style.background =
        secondPhotoActive ? 'rgba(255,255,255,.4)' : '#fff';

      dot2.style.background =
        secondPhotoActive ? '#fff' : 'rgba(255,255,255,.4)';

    }, { passive: true });

    wrapper.addEventListener('click', () => {
      if (
        card.dataset.hasPhoto1 === 'true' &&
        card.dataset.hasPhoto2 === 'true'
      ) {
        const nextPosition =
          wrapper.scrollLeft < wrapper.clientWidth / 2
            ? wrapper.clientWidth
            : 0;

        wrapper.scrollTo({
          left: nextPosition,
          behavior: 'smooth'
        });
      }
    });

    // ========================================================
    // CARREGAMENTO DAS IMAGENS
    // ========================================================

    img1.onload = () => {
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
      if (img1.dataset.hasApi === 'true') {
        img1.dataset.hasApi = 'false';
        img1.dataset.extIndex = '0';

        img1.src =
          `${encodeURIComponent(item.codigo)}.${CONFIG.IMAGE_EXTENSIONS[0]}`;

        return;
      }

      const nextIndex =
        Number(img1.dataset.extIndex || 0) + 1;

      if (nextIndex < CONFIG.IMAGE_EXTENSIONS.length) {
        img1.dataset.extIndex = String(nextIndex);

        img1.src =
          `${encodeURIComponent(item.codigo)}.${CONFIG.IMAGE_EXTENSIONS[nextIndex]}`;

      } else {
        card.dataset.hasPhoto1 = 'false';
        card.updateVisibility();
      }
    };

    img2.onload = () => {
      img2.style.opacity = '1';
      card.dataset.hasPhoto2 = 'true';
      card.updateVisibility();
    };

    img2.onerror = () => {
      const nextIndex =
        Number(img2.dataset.extIndex || 0) + 1;

      if (nextIndex < CONFIG.IMAGE_EXTENSIONS.length) {
        img2.dataset.extIndex = String(nextIndex);

        img2.src =
          `${encodeURIComponent(item.codigo)}_2.${CONFIG.IMAGE_EXTENSIONS[nextIndex]}`;

      } else {
        card.dataset.hasPhoto2 = 'false';
        card.updateVisibility();
      }
    };

    card.updateVisibility();

    return card;
  }

  // ==========================================================
  // ENVIO DE FOTOS
  // ==========================================================

  function handleUpload(item, card, button, photoIndex) {

    acaoDeCameraPendente = () => {

      const input = document.createElement('input');

      input.type = 'file';
      input.accept = 'image/*';
      input.style.display = 'none';

      document.body.appendChild(input);

      input.onchange = () => {

        const file = input.files && input.files[0];

        document.body.removeChild(input);

        if (!file) return;

        const pin = prompt(
          '🔒 Digite a senha para AUTORIZAR o envio desta foto:'
        );

        if (pin === null) return;

        if (pin.trim() !== CONFIG.PIN_CORRETO) {
          alert('Senha incorreta! Envio cancelado.');
          return;
        }

        const originalHTML = button.innerHTML;

        button.disabled = true;
        button.innerHTML = '⏳ Enviando...';

        document.getElementById('cloud-upload-overlay')
          .classList.add('active');

        document.getElementById('cloud-upload-desc').textContent =
          `Enviando foto ${photoIndex} do item ${item.codigo}...`;

        const reader = new FileReader();

        reader.onerror = () => {
          document.getElementById('cloud-upload-overlay')
            .classList.remove('active');

          button.disabled = false;
          button.innerHTML = originalHTML;

          alert('Não foi possível ler a imagem selecionada.');
        };

        reader.onload = event => {

          const image = new Image();

          image.onerror = () => {
            document.getElementById('cloud-upload-overlay')
              .classList.remove('active');

            button.disabled = false;
            button.innerHTML = originalHTML;

            alert('O arquivo selecionado não é uma imagem válida.');
          };

          image.onload = async () => {

            let width = image.width;
            let height = image.height;

            if (width > height && width > CONFIG.MAX_IMAGE_DIMENSION) {
              height = Math.round(
                height * CONFIG.MAX_IMAGE_DIMENSION / width
              );

              width = CONFIG.MAX_IMAGE_DIMENSION;

            } else if (
              height >= width &&
              height > CONFIG.MAX_IMAGE_DIMENSION
            ) {
              width = Math.round(
                width * CONFIG.MAX_IMAGE_DIMENSION / height
              );

              height = CONFIG.MAX_IMAGE_DIMENSION;
            }

            const canvas = document.createElement('canvas');

            canvas.width = width;
            canvas.height = height;

            const context = canvas.getContext('2d');

            context.fillStyle = '#fff';
            context.fillRect(0, 0, width, height);

            context.drawImage(image, 0, 0, width, height);

            const base64 = canvas.toDataURL(
              'image/jpeg',
              CONFIG.IMAGE_JPEG_QUALITY
            );

            try {

              const response = await fetch(CONFIG.API_URL, {
                method: 'POST',

                body: JSON.stringify({
                  codigo: item.codigo,
                  foto: base64,
                  indice: photoIndex
                })
              });

              const result = await response.json();

              if (
                response.ok &&
                (
                  result.status === 'sucesso' ||
                  result.result === 'sucesso'
                )
              ) {

                const targetImage =
                  card.querySelector('.img-' + photoIndex);

                targetImage.src = base64;
                targetImage.dataset.extIndex = '0';

                if (height > width) {
                  card.classList.add('card-vertical');
                } else {
                  card.classList.remove('card-vertical');
                }

                if (photoIndex === 1) {
                  item.foto = base64;
                  card.dataset.hasPhoto1 = 'true';

                } else {
                  item.foto2 = base64;
                  card.dataset.hasPhoto2 = 'true';
                }

                card.updateVisibility();

                showToast(`Foto ${photoIndex} salva com sucesso!`);

              } else {
                alert(
                  'Falha ao salvar a foto: ' + JSON.stringify(result)
                );
              }

            } catch (error) {
              alert('Erro de conexão: ' + error.message);

            } finally {

              document.getElementById('cloud-upload-overlay')
                .classList.remove('active');

              button.disabled = false;
              button.innerHTML = originalHTML;
            }
          };

          image.src = event.target.result;
        };

        reader.readAsDataURL(file);
      };

      input.click();
    };

    document.getElementById('cameraTipModal')
      .classList.add('active');
  }

  // ==========================================================
  // MODAL DE CÂMERA
  // ==========================================================

  function initCameraModal() {

    const cancelButton =
      document.getElementById('btnCancelCamera');

    const confirmButton =
      document.getElementById('btnConfirmCamera');

    const modal =
      document.getElementById('cameraTipModal');

    if (cancelButton) {
      cancelButton.addEventListener('click', () => {

        modal.classList.remove('active');

        acaoDeCameraPendente = null;
      });
    }

    if (confirmButton) {
      confirmButton.addEventListener('click', () => {

        modal.classList.remove('active');

        if (acaoDeCameraPendente) {
          acaoDeCameraPendente();
        }

        acaoDeCameraPendente = null;
      });
    }
  }

  // ==========================================================
  // INICIALIZAÇÃO
  // ==========================================================

  function init() {
    initTheme();
    initCameraModal();
    fetchCatalogFromApi();
  }

  if (document.readyState === 'loading') {

    document.addEventListener(
      'DOMContentLoaded',
      init,
      { once: true }
    );

  } else {
    init();
  }

})();