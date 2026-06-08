const state = {
  files: [],
  currentFile: null,
  currentScreen: null,
  loadedCss: new Set(),
  loadedJs: new Set(),
  resizing: null,
  zoomMode: "fit",
  zoom: 1,
  panX: 0,
  panY: 0,
  draggingPreview: false,
  previewDragStartX: 0,
  previewDragStartY: 0,
  previewStartPanX: 0,
  previewStartPanY: 0,
  applyingViewerTransform: false,
  fitProtectionScheduled: false,
  actionFlag: null,
  flowScreens: new Map(),
};

const config = {
  staticMode: Boolean(window.ATM_STATIC_MODE),
  apiBase: String(window.ATM_API_BASE || "").replace(/\/$/, ""),
  dataBase: window.ATM_DATA_BASE || "xml_cache/",
  assetBase: window.ATM_ASSET_BASE || "/atmf/",
};

const DEFAULT_LAYOUT = {
  left: 15,
  center: 65,
  right: 20,
};
const MIN_WIDTHS = {
  left: 200,
  center: 500,
  right: 250,
};
const LAYOUT_STORAGE_KEY = "atmXmlViewer.panelLayout.v1";

const screenList = document.getElementById("screenList");
const screenSearch = document.getElementById("screenSearch");
const atmStage = document.getElementById("atmStage");
const atmScreen = document.getElementById("atmScreen");
const atmViewport = document.querySelector(".atm-viewport");
const loadStatus = document.getElementById("loadStatus");
const currentTitle = document.getElementById("currentTitle");
const screenSizeText = document.getElementById("screenSizeText");
const buttonLog = document.getElementById("buttonLog");
const flowLog = document.getElementById("flowLog");
const layout = document.querySelector(".layout");
const leftPanel = document.querySelector(".left-panel");
const viewerPanel = document.querySelector(".viewer-panel");
const rightPanel = document.querySelector(".right-panel");
const leftSplitter = document.getElementById("leftSplitter");
const rightSplitter = document.getElementById("rightSplitter");
const zoomButtons = document.querySelectorAll(".zoom-button[data-zoom]");
const flowNextButton = document.getElementById("flowNextButton");
const flowAutoButton = document.getElementById("flowAutoButton");

function setStatus(message) {
  loadStatus.textContent = message;
}

async function fetchJson(url) {
  const response = await fetch(url);
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || "요청 실패");
  }
  return data;
}

function apiPath(path) {
  return `${config.apiBase}${path}`;
}

function joinBasePath(base, path) {
  const normalizedBase = String(base || "").replace(/\/?$/, "/");
  return `${normalizedBase}${String(path || "").replace(/^\//, "")}`;
}

async function postJson(url, payload) {
  const response = await fetch(url, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.reason || data.error || "요청 실패");
  }
  return data;
}

async function boot() {
  try {
    initResizableLayout();
    initPreviewControls();
    setStatus(config.staticMode ? "캐시 목록 로딩..." : "XML 목록 로딩...");
    const data = await loadScreenIndex();
    state.files = data.files;
    if (config.staticMode) {
      await loadStaticFlow();
    }
    renderScreenList();

    const initial = window.ATM_INITIAL_FILE || state.files[0];
    if (initial) {
      await loadScreen(initial);
    } else {
      setStatus("XML 파일이 없습니다.");
    }
  } catch (error) {
    setStatus(error.message);
  }
}

async function loadScreenIndex() {
  if (config.staticMode) {
    return loadStaticScreenIndex();
  }

  try {
    return await fetchJson(apiPath("/api/screens"));
  } catch (error) {
    console.warn("[Viewer] API unavailable. Falling back to xml_cache.", error);
    config.staticMode = true;
    return loadStaticScreenIndex();
  }
}

async function loadStaticScreenIndex() {
  const data = await fetchJson(joinBasePath(config.dataBase, "index.json"));
  return {
    files: data.files || [],
    count: (data.files || []).length,
  };
}

async function loadStaticFlow() {
  try {
    const flow = await fetchJson(`flow.json?ts=${Date.now()}`);
    state.flowScreens = new Map(
      (flow.screens || [])
        .filter((screen) => screen.screen_id)
        .map((screen) => [String(screen.screen_id), screen])
    );
    console.log("[Flow] loaded flow.json", state.flowScreens.size);
  } catch (error) {
    state.flowScreens = new Map();
    console.warn("[Flow] flow.json load failed. Using cached flow_candidates.", error);
  }
}

function initResizableLayout() {
  applySavedLayout();
  requestAnimationFrame(() => {
    applySavedLayout();
    refreshScreenTransform();
  });

  leftSplitter.addEventListener("mousedown", (event) => startResize(event, "left"));
  rightSplitter.addEventListener("mousedown", (event) => startResize(event, "right"));
  leftSplitter.addEventListener("dblclick", resetPanelLayout);
  rightSplitter.addEventListener("dblclick", resetPanelLayout);

  window.addEventListener("mousemove", resizePanels);
  window.addEventListener("mouseup", stopResize);
  window.addEventListener("resize", () => {
    applyPanelLayout(getCurrentLayoutPercent());
    refreshScreenTransform();
  });
}

function initPreviewControls() {
  initStyleMutationTracing();

  zoomButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const value = button.dataset.zoom;
      if (value === "fit") {
        setFitMode();
      } else {
        setZoom(Number(value));
      }
    });
  });

  atmViewport.addEventListener("wheel", handlePreviewWheel, {passive: false});
  atmViewport.addEventListener("mousedown", startPreviewDrag);
  window.addEventListener("mousemove", dragPreview);
  window.addEventListener("mouseup", stopPreviewDrag);

  const resizeObserver = new ResizeObserver(() => {
    if (state.zoomMode === "fit") {
      fitScreen();
    } else {
      clampPan();
      applyScreenTransform();
    }
  });
  resizeObserver.observe(atmViewport);

  flowNextButton.addEventListener("click", () => continueFlow("step"));
  flowAutoButton.addEventListener("click", () => continueFlow("auto"));
}

function initStyleMutationTracing() {
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type !== "attributes" || mutation.attributeName !== "style") {
        continue;
      }

      if (state.applyingViewerTransform) {
        continue;
      }

      const oldStyle = mutation.oldValue || "";
      const newStyle = mutation.target.getAttribute("style") || "";
      if (!styleTouchesPreviewSize(oldStyle, newStyle)) {
        continue;
      }

      console.warn(
        "[ATM JS]",
        describeMutatedTarget(mutation.target),
        diffPreviewStyle(oldStyle, newStyle)
      );

      if (state.zoomMode === "fit") {
        scheduleFitProtection();
      }
    }
  });

  [
    document.documentElement,
    document.body,
    layout,
    viewerPanel,
    atmViewport,
    atmStage,
    atmScreen,
  ].forEach((target) => {
    observer.observe(target, {
      attributes: true,
      attributeFilter: ["style"],
      attributeOldValue: true,
    });
  });
}

function describeMutatedTarget(target) {
  if (target === document.documentElement) {
    return "html";
  }
  if (target === document.body) {
    return "body";
  }
  return target.id || target.className || target.tagName;
}

function styleTouchesPreviewSize(oldStyle, newStyle) {
  const keys = ["transform", "width", "height", "scale"];
  return keys.some((key) => oldStyle.includes(key) || newStyle.includes(key));
}

function diffPreviewStyle(oldStyle, newStyle) {
  return {
    old: pickPreviewStyle(oldStyle),
    new: pickPreviewStyle(newStyle),
  };
}

function pickPreviewStyle(styleText) {
  const result = {};
  for (const part of styleText.split(";")) {
    const [rawKey, ...rawValue] = part.split(":");
    if (!rawKey || rawValue.length === 0) {
      continue;
    }

    const key = rawKey.trim();
    if (["transform", "width", "height", "scale", "margin-left", "margin-top"].includes(key)) {
      result[key] = rawValue.join(":").trim();
    }
  }
  return result;
}

function scheduleFitProtection() {
  if (state.fitProtectionScheduled) {
    return;
  }

  state.fitProtectionScheduled = true;
  requestAnimationFrame(() => {
    state.fitProtectionScheduled = false;
    if (state.zoomMode === "fit") {
      console.warn("[Viewer Fit Lock] external preview style change detected. Re-applying Fit.");
      fitScreen();
    }
  });
}

function startResize(event, splitter) {
  event.preventDefault();
  const widths = getPanelWidths();
  state.resizing = {
    splitter,
    startX: event.clientX,
    startLeft: widths.left,
    startCenter: widths.center,
    startRight: widths.right,
  };
  document.body.classList.add("resizing");
  event.currentTarget.classList.add("dragging");
}

function resizePanels(event) {
  if (!state.resizing) {
    return;
  }

  const total = getResizableWidth();
  const delta = event.clientX - state.resizing.startX;
  let nextLeft = state.resizing.startLeft;
  let nextCenter = state.resizing.startCenter;
  let nextRight = state.resizing.startRight;

  if (state.resizing.splitter === "left") {
    nextLeft = state.resizing.startLeft + delta;
    nextCenter = state.resizing.startCenter - delta;
  } else {
    nextCenter = state.resizing.startCenter + delta;
    nextRight = state.resizing.startRight - delta;
  }

  const constrained = constrainWidths(nextLeft, nextCenter, nextRight, total, state.resizing.splitter);
  setPanelWidths(constrained);
  refreshScreenTransform();
}

function stopResize() {
  if (!state.resizing) {
    return;
  }

  state.resizing = null;
  document.body.classList.remove("resizing");
  leftSplitter.classList.remove("dragging");
  rightSplitter.classList.remove("dragging");
  savePanelLayout();
}

function constrainWidths(left, center, right, total, splitter) {
  let nextLeft = left;
  let nextCenter = center;
  let nextRight = right;

  if (splitter === "left") {
    nextLeft = Math.max(MIN_WIDTHS.left, nextLeft);
    nextCenter = total - nextLeft - nextRight;
    if (nextCenter < MIN_WIDTHS.center) {
      nextCenter = MIN_WIDTHS.center;
      nextLeft = total - nextCenter - nextRight;
    }
  } else {
    nextRight = Math.max(MIN_WIDTHS.right, nextRight);
    nextCenter = total - nextLeft - nextRight;
    if (nextCenter < MIN_WIDTHS.center) {
      nextCenter = MIN_WIDTHS.center;
      nextRight = total - nextLeft - nextCenter;
    }
  }

  if (nextLeft < MIN_WIDTHS.left || nextRight < MIN_WIDTHS.right) {
    return getPanelWidths();
  }

  return {
    left: nextLeft,
    center: nextCenter,
    right: nextRight,
  };
}

function getResizableWidth() {
  return leftPanel.offsetWidth + viewerPanel.offsetWidth + rightPanel.offsetWidth;
}

function getPanelWidths() {
  return {
    left: leftPanel.offsetWidth,
    center: viewerPanel.offsetWidth,
    right: rightPanel.offsetWidth,
  };
}

function setPanelWidths(widths) {
  leftPanel.style.flex = `0 0 ${widths.left}px`;
  viewerPanel.style.flex = `0 0 ${widths.center}px`;
  rightPanel.style.flex = `0 0 ${widths.right}px`;
}

function getCurrentLayoutPercent() {
  const widths = getPanelWidths();
  const total = getResizableWidth();
  if (!total) {
    return DEFAULT_LAYOUT;
  }

  return {
    left: (widths.left / total) * 100,
    center: (widths.center / total) * 100,
    right: (widths.right / total) * 100,
  };
}

function applyPanelLayout(percentLayout) {
  const total = getResizableWidth();
  if (!total) {
    return;
  }

  let widths = {
    left: (total * percentLayout.left) / 100,
    center: (total * percentLayout.center) / 100,
    right: (total * percentLayout.right) / 100,
  };

  widths = normalizeMinimumWidths(widths, total);
  setPanelWidths(widths);
}

function normalizeMinimumWidths(widths, total) {
  const next = {...widths};
  next.left = Math.max(MIN_WIDTHS.left, next.left);
  next.right = Math.max(MIN_WIDTHS.right, next.right);
  next.center = total - next.left - next.right;

  if (next.center < MIN_WIDTHS.center) {
    next.center = MIN_WIDTHS.center;
    const remaining = Math.max(0, total - next.center);
    const sideTotal = Math.max(MIN_WIDTHS.left + MIN_WIDTHS.right, next.left + next.right);
    next.left = Math.max(MIN_WIDTHS.left, (remaining * next.left) / sideTotal);
    next.right = Math.max(MIN_WIDTHS.right, remaining - next.left);
  }

  return next;
}

function savePanelLayout() {
  localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(getCurrentLayoutPercent()));
}

function applySavedLayout() {
  const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
  if (!raw) {
    applyPanelLayout(DEFAULT_LAYOUT);
    return;
  }

  try {
    applyPanelLayout(JSON.parse(raw));
  } catch {
    applyPanelLayout(DEFAULT_LAYOUT);
  }
}

function resetPanelLayout() {
  localStorage.removeItem(LAYOUT_STORAGE_KEY);
  applyPanelLayout(DEFAULT_LAYOUT);
  refreshScreenTransform();
}

function renderScreenList() {
  const keyword = screenSearch.value.trim().toLowerCase();
  const files = keyword
    ? state.files.filter((file) => file.toLowerCase().includes(keyword))
    : state.files;

  screenList.innerHTML = "";
  for (const file of files) {
    const button = document.createElement("button");
    button.className = "screen-item";
    button.textContent = file;
    button.dataset.file = file;
    button.classList.toggle("active", file === state.currentFile);
    button.addEventListener("click", () => loadScreen(file));
    screenList.appendChild(button);
  }
}

async function loadScreen(filename) {
  try {
    setStatus(`${filename} 분석 중...`);
    const screen = await loadScreenData(filename);
    state.currentFile = filename;
    state.currentScreen = normalizeScreenResources(screen);

    await loadOriginalCss(state.currentScreen.css_files || []);
    auditGlobalCssImpact("after ATMFONT CSS");
    renderScreen(state.currentScreen);
    updateInfoPanel(state.currentScreen);
    renderScreenList();
    await loadOriginalJs(state.currentScreen.js_files || []);
    auditGlobalCssImpact("after ATMFONT JS");
    runCustomFunctions(state.currentScreen.custom || []);
    auditGlobalCssImpact("after Custom JS");
    console.log(
      "[ATM JS]",
      `loaded=${(screen.js_files || []).length}`,
      `custom=${(screen.custom || []).length}`,
      `zoomMode=${state.zoomMode}`,
      `scale=${state.zoom.toFixed(4)}`
    );
    if (state.zoomMode === "fit") {
      scheduleFitProtection();
    }

    setStatus(`${filename} 렌더링 완료`);
  } catch (error) {
    setStatus(error.message);
  }
}

async function loadScreenData(filename) {
  if (config.staticMode) {
    return loadStaticScreen(filename);
  }
  return fetchJson(apiPath(`/api/screen/${encodeURIComponent(filename)}`));
}

async function loadStaticScreen(filename) {
  const cacheName = `${filename.replace(/\.xml$/i, "")}.json`;
  return fetchJson(joinBasePath(config.dataBase, cacheName));
}

function normalizeScreenResources(screen) {
  if (!config.staticMode) {
    return screen;
  }

  const convertAtmfUrl = (url) => {
    if (!url || !String(url).startsWith("/atmf/")) {
      return url;
    }
    return joinBasePath(config.assetBase, String(url).replace(/^\/atmf\//, ""));
  };

  const sourceElements = screen.elements && screen.elements.length
    ? screen.elements
    : buildStaticElements(screen);

  const normalized = {
    ...screen,
    flow_candidates: getStaticFlowCandidates(screen),
    css_files: (screen.css_files || []).map(convertAtmfUrl),
    js_files: (screen.js_files || []).map(convertAtmfUrl),
    elements: sourceElements.map((element) => {
      if (!element.resource || !element.resource.url) {
        return element;
      }
      return {
        ...element,
        resource: {
          ...element.resource,
          url: convertAtmfUrl(element.resource.url),
        },
      };
    }),
  };

  return normalized;
}

function getStaticFlowCandidates(screen) {
  const flowEntry = state.flowScreens.get(String(screen.screen_id || ""));
  if (!flowEntry) {
    return screen.flow_candidates || [];
  }
  return [normalizeStaticFlowEntry(flowEntry)];
}

function normalizeStaticFlowEntry(entry) {
  const nextScreens = [];
  if (entry.next_screen) {
    nextScreens.push(entry.next_screen);
  }
  for (const button of entry.buttons || []) {
    if (button.next_screen) {
      nextScreens.push(button.next_screen);
    }
  }
  for (const branch of entry.branches || []) {
    if (branch.next_screen) {
      nextScreens.push(branch.next_screen);
    }
  }

  return {
    screen_id: entry.screen_id,
    layer: entry.layer,
    type: entry.type,
    default_next_screen: entry.default_next_screen || getNextLayerFirstScreen(entry),
    next_screens: nextScreens,
    buttons: entry.buttons || [],
    branches: entry.branches || [],
    parse_mode: "json",
  };
}

function getNextLayerFirstScreen(entry) {
  const currentLayer = Number(entry.layer);
  if (!Number.isFinite(currentLayer)) {
    return null;
  }

  const screens = Array.from(state.flowScreens.values());
  const nextLayers = screens
    .map((screen) => Number(screen.layer))
    .filter((layer) => Number.isFinite(layer) && layer > currentLayer);
  if (!nextLayers.length) {
    return null;
  }

  const nextLayer = Math.min(...nextLayers);
  const nextScreen = screens.find((screen) => Number(screen.layer) === nextLayer && screen.screen_id);
  return nextScreen ? String(nextScreen.screen_id) : null;
}

function buildStaticElements(screen) {
  const elements = [
    ...(screen.boxes || []).map((box) => ({...box, render_type: "box"})),
    ...(screen.images || []).map((image) => ({
      ...image,
      render_type: "image",
      resource: resolveStaticResource(image.image_path, "image"),
    })),
    ...(screen.buttons || [])
      .filter((button) => button.visible !== "meta")
      .map((button) => ({
        ...button,
        render_type: "button",
        resource: resolveStaticResource(button.image_path, "button"),
      })),
    ...(screen.labels || []).map((label) => ({...label, render_type: "label"})),
  ];

  elements.sort((left, right) => {
    const layerDiff = Number(left.layer || 0) - Number(right.layer || 0);
    if (layerDiff !== 0) {
      return layerDiff;
    }
    return String(left.render_type || "").localeCompare(String(right.render_type || ""));
  });
  return elements;
}

function resolveStaticResource(resourcePath, type) {
  if (!resourcePath) {
    return {exists: false, url: "", path: ""};
  }

  const filename = String(resourcePath).replaceAll("\\", "/").split("/").pop();
  const path = type === "button"
    ? `images/btn_kr/${filename}`
    : `images/img_kr/${filename}`;
  return {
    exists: true,
    url: joinBasePath(config.assetBase, path),
    path,
  };
}

async function loadOriginalCss(files) {
  for (const href of files) {
    if (state.loadedCss.has(href)) {
      continue;
    }

    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    link.dataset.atmfont = "true";
    document.head.appendChild(link);
    state.loadedCss.add(href);
  }
  ensureViewerCssGuard();
}

function ensureViewerCssGuard() {
  const id = "viewer-css-guard";
  document.getElementById(id)?.remove();

  const style = document.createElement("style");
  style.id = id;
  style.textContent = `
    html, body {
      width: 100vw !important;
      height: 100vh !important;
      min-width: 0 !important;
      min-height: 0 !important;
      overflow: hidden !important;
      transform: none !important;
      transform-origin: initial !important;
    }
    .layout {
      width: auto !important;
      height: calc(100vh - 44px) !important;
      transform: none !important;
    }
    .viewer-panel,
    .atm-viewport {
      transform: none !important;
    }
  `;
  document.head.appendChild(style);
  console.log("[Viewer CSS Guard] re-applied after ATMFONT CSS load");
}

function auditGlobalCssImpact(stageLabel) {
  const htmlStyle = getComputedStyle(document.documentElement);
  const bodyStyle = getComputedStyle(document.body);
  const viewportRect = atmViewport.getBoundingClientRect();
  const screenRect = atmScreen.getBoundingClientRect();

  const htmlLooksClamped = Math.round(Number.parseFloat(htmlStyle.width)) === 1024
    || Math.round(Number.parseFloat(htmlStyle.height)) === 768;
  const bodyLooksClamped = Math.round(Number.parseFloat(bodyStyle.width)) === 1024
    || Math.round(Number.parseFloat(bodyStyle.height)) === 768;

  if (htmlLooksClamped || bodyLooksClamped) {
    console.warn(
      "[ATM CSS]",
      stageLabel,
      "html/body size resembles ATM fixed CSS.",
      {
        html: `${htmlStyle.width} x ${htmlStyle.height}`,
        body: `${bodyStyle.width} x ${bodyStyle.height}`,
      }
    );
  } else {
    console.log(
      "[ATM CSS]",
      stageLabel,
      {
        html: `${htmlStyle.width} x ${htmlStyle.height}`,
        body: `${bodyStyle.width} x ${bodyStyle.height}`,
      }
    );
  }

  console.log(
    "[Preview Actual]",
    stageLabel,
    {
      preview: `${Math.round(viewportRect.width)}x${Math.round(viewportRect.height)}`,
      renderedScreen: `${Math.round(screenRect.width)}x${Math.round(screenRect.height)}`,
      xml: state.currentScreen
        ? `${state.currentScreen.screen_size.width}x${state.currentScreen.screen_size.height}`
        : "-",
      scale: state.zoom,
      zoomMode: state.zoomMode,
    }
  );
}

async function loadOriginalJs(files) {
  for (const src of files) {
    if (state.loadedJs.has(src)) {
      continue;
    }

    await new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = false;
      script.onload = resolve;
      script.onerror = () => {
        console.warn("[ATMFONT JS load failed]", src);
        resolve();
      };
      document.body.appendChild(script);
      state.loadedJs.add(src);
    });
  }
}

function runCustomFunctions(customItems) {
  for (const item of customItems) {
    if (!item.script) {
      continue;
    }

    const functionName = item.script.replace(/\.js$/i, "");
    const fn = window[functionName];
    if (typeof fn !== "function") {
      continue;
    }

    try {
      fn(item.param || "", item);
      appendLog(`[JS] ${functionName}(${item.param || ""}) 실행`);
    } catch (error) {
      console.warn("[Custom JS ignored]", functionName, error);
      appendLog(`[JS 오류 무시] ${functionName}: ${error.message}`);
    }
  }
}

function renderScreen(screen) {
  const width = screen.screen_size.width;
  const height = screen.screen_size.height;

  atmScreen.innerHTML = "";
  atmScreen.style.width = `${width}px`;
  atmScreen.style.height = `${height}px`;
  currentTitle.textContent = `${screen.screen_id} / ${screen.filename}`;
  state.zoomMode = "fit";
  screenSizeText.textContent = `Screen ${screen.filename} · ${width} x ${height} · Zoom -`;

  for (const element of screen.elements) {
    atmScreen.appendChild(createElementNode(element));
  }

  fitScreen();
}

function createElementNode(element) {
  if (element.render_type === "box") {
    return createBox(element);
  }
  if (element.render_type === "image") {
    return createImage(element);
  }
  if (element.render_type === "button") {
    return createButton(element);
  }
  return createLabel(element);
}

function applyBaseStyle(node, element) {
  node.classList.add("atm-element");
  if (element.class_name) {
    for (const className of String(element.class_name).split(/\s+/)) {
      if (className) {
        node.classList.add(className);
      }
    }
  }

  node.style.left = `${element.x || 0}px`;
  node.style.top = `${element.y || 0}px`;
  node.style.width = `${element.width || 0}px`;
  node.style.height = `${element.height || 0}px`;
  node.style.zIndex = String(element.layer || 0);
}

function createBox(element) {
  const node = document.createElement("div");
  applyBaseStyle(node, element);
  node.classList.add("atm-box");
  node.style.background = element.background || "#ffffff";
  node.style.borderColor = element.border || "transparent";
  node.style.opacity = element.alpha ?? 1;
  return node;
}

function createImage(element) {
  const node = document.createElement("div");
  applyBaseStyle(node, element);
  node.classList.add("atm-image");
  node.innerHTML = renderImageContent(element);
  return node;
}

function createButton(element) {
  const node = document.createElement("button");
  applyBaseStyle(node, element);
  node.classList.add("atm-button");
  node.type = "button";
  node.innerHTML = `
    ${renderImageContent(element)}
    <div class="btnTxt atm-button-text">${element.raw_text || escapeHtml(element.text || "")}</div>
  `;
  applyButtonTextStyle(node.querySelector(".atm-button-text"), element.text_style || {});
  node.addEventListener("click", () => {
    handleAtmButtonClick(element);
  });
  return node;
}

async function handleAtmButtonClick(element) {
  const buttonText = stripHtml(element.raw_text || element.text || "Button");
  const returnValue = element.return_value || "";
  appendLog(`[${buttonText}]\nReturn=${returnValue || "-"}`);

  if (!state.currentScreen || !state.currentScreen.screen_id) {
    appendFlowLog("현재 screen_id가 없어 flow 이동을 수행할 수 없습니다.");
    return;
  }

  try {
    console.log("[Flow Debug] Current Screen", state.currentScreen.screen_id);
    console.log("[Flow Debug] Return Value", returnValue);
    console.log("[Flow Debug] Action Flag(before)", state.actionFlag);

    const payload = {
      current_screen_id: state.currentScreen.screen_id,
      return_value: returnValue,
      action_flag: state.actionFlag,
      mode: "step",
    };
    const result = config.staticMode
      ? navigateStaticFlow(payload)
      : await postJson(apiPath("/api/flow/navigate"), payload);

    state.actionFlag = result.action_flag || state.actionFlag;
    console.log("[Flow Debug] Action Flag(after)", state.actionFlag);
    console.log("[Flow Debug] Next Screen", result.final_screen);
    console.log("[Flow Debug] XML Loaded", result.xml_filename);

    appendFlowLog(result.flow_log.join("\n→ "));
    appendFlowDebugSteps(result.debug_steps || []);

    if (result.xml_filename) {
      await loadScreen(result.xml_filename);
    }
  } catch (error) {
    console.warn("[Flow Debug] navigation failed", error);
    appendFlowLog(`Flow 이동 실패: ${error.message}`);
  }
}

async function continueFlow(mode) {
  if (!state.currentScreen || !state.currentScreen.screen_id) {
    appendFlowLog("현재 screen_id가 없어 flow 이동을 수행할 수 없습니다.");
    return;
  }

  try {
    console.log("[Flow Debug] Continue Mode", mode);
    console.log("[Flow Debug] Current Screen", state.currentScreen.screen_id);
    console.log("[Flow Debug] Action Flag", state.actionFlag);

    const payload = {
      current_screen_id: state.currentScreen.screen_id,
      return_value: null,
      action_flag: state.actionFlag,
      mode,
    };
    const result = config.staticMode
      ? navigateStaticFlow(payload)
      : await postJson(apiPath("/api/flow/navigate"), payload);

    state.actionFlag = result.action_flag || state.actionFlag;
    console.log("[Flow Debug] Next Screen", result.final_screen);
    console.log("[Flow Debug] XML Loaded", result.xml_filename);

    appendFlowLog(result.flow_log.join("\n→ "));
    appendFlowDebugSteps(result.debug_steps || []);

    if (result.xml_filename) {
      await loadScreen(result.xml_filename);
    }
  } catch (error) {
    console.warn("[Flow Debug] continue failed", error);
    appendFlowLog(`Flow ${mode} 실패: ${error.message}`);
  }
}

function navigateStaticFlow(payload) {
  const currentScreen = state.currentScreen;
  const currentScreenId = String(payload.current_screen_id || currentScreen?.screen_id || "");
  const returnValue = payload.return_value;
  const actionFlag = extractActionFlag(returnValue) || payload.action_flag || state.actionFlag;
  const candidates = currentScreen?.flow_candidates || [];
  const flowLog = [currentScreenId];
  const debugSteps = [];
  let nextScreen = null;

  if (returnValue) {
    for (const entry of candidates) {
      const matchedButton = (entry.buttons || []).find((button) => {
        const buttonFlag = button.set_action_flag || extractActionFlag(button.return_value);
        return String(buttonFlag || "") === String(actionFlag || "");
      });
      if (matchedButton?.next_screen) {
        nextScreen = matchedButton.next_screen;
        break;
      }

      const actionIndex = (entry.action_flags || []).findIndex((flag) => {
        return String(flag || "") === String(actionFlag || "");
      });
      if (actionIndex >= 0 && entry.next_screens?.[actionIndex]) {
        nextScreen = entry.next_screens[actionIndex];
        break;
      }
    }
    if (!nextScreen) {
      const entryWithDefault = candidates.find((entry) => entry.default_next_screen);
      nextScreen = entryWithDefault?.default_next_screen;
    }
    flowLog.push(actionFlag || normalizeReturnValue(returnValue), String(nextScreen || ""));
    debugSteps.push({
      current_screen: currentScreenId,
      return_value: returnValue,
      action_flag: actionFlag,
      next_screen: nextScreen,
    });
  } else {
    const entry = candidates[0] || {};
    if (entry.type === "auto") {
      nextScreen = entry.next_screens?.[0];
      flowLog.push(String(nextScreen || ""));
      debugSteps.push({
        current_screen: currentScreenId,
        type: "auto",
        action_flag: actionFlag,
        next_screen: nextScreen,
      });
    } else if (entry.type === "branch") {
      const branch = (entry.branches || []).find((item) => String(item.value) === String(actionFlag));
      nextScreen = branch?.next_screen || entry.default_next_screen || entry.branches?.[0]?.next_screen;
      flowLog.push(String(nextScreen || ""));
      debugSteps.push({
        current_screen: currentScreenId,
        type: "branch",
        action_flag: actionFlag,
        next_screen: nextScreen,
      });
    } else if (entry.type === "button" && entry.default_next_screen) {
      nextScreen = entry.default_next_screen;
      flowLog.push(String(nextScreen || ""));
      debugSteps.push({
        current_screen: currentScreenId,
        type: "button",
        fallback: "default_next_screen",
        action_flag: actionFlag,
        next_screen: nextScreen,
      });
    }
  }

  const xmlFilename = screenIdToStaticFilename(nextScreen);
  if (!xmlFilename) {
    throw new Error(`정적 캐시에서 다음 화면을 찾지 못했습니다: ${nextScreen || "-"}`);
  }

  return {
    ok: true,
    final_screen: String(nextScreen),
    xml_filename: xmlFilename,
    xml_exists: true,
    flow_log: flowLog.filter(Boolean),
    debug_steps: debugSteps,
    action_flag: actionFlag,
  };
}

function screenIdToStaticFilename(screenId) {
  if (!screenId) {
    return null;
  }

  const text = String(screenId);
  const candidates = [
    `${text}.xml`,
    `${text.toUpperCase()}.xml`,
    `${text.toLowerCase()}.xml`,
    `KR${text}.xml`,
    `KR${text.padStart(4, "0")}.xml`,
  ];
  return candidates.find((candidate) => state.files.includes(candidate)) || null;
}

function normalizeReturnValue(value) {
  return String(value || "").replaceAll("[", "").replaceAll("]", "").trim();
}

function extractActionFlag(value) {
  const text = String(value || "").trim();
  return text ? text[0] : null;
}

function createLabel(element) {
  const node = document.createElement("div");
  applyBaseStyle(node, element);
  node.classList.add("atm-label");
  node.innerHTML = element.raw_text || escapeHtml(element.text || "");
  node.style.color = element.color || "#000000";
  node.style.fontSize = `${element.font_size || 20}px`;
  node.style.textAlign = normalizeAlign(element.align);
  if (!element.width) {
    node.style.width = "auto";
  }
  if (!element.height) {
    node.style.height = "auto";
  }
  return node;
}

function renderImageContent(element) {
  if (element.resource && element.resource.exists) {
    return `<img src="${element.resource.url}" alt="${escapeHtml(element.resource.path || "")}">`;
  }

  const label = element.image_path ? `No Image\n${element.image_path}` : "No Image";
  return `<div class="no-image">${escapeHtml(label)}</div>`;
}

function applyButtonTextStyle(node, style) {
  if (!node) {
    return;
  }

  node.style.color = style.color || "#000000";
  node.style.fontSize = `${style.font_size || 20}px`;
  node.style.textAlign = normalizeAlign(style.align || "center");
  node.style.justifyContent = normalizeFlexAlign(style.align || "center");

  if (style.top || style.left) {
    node.style.inset = "auto";
    node.style.top = `${style.top || 0}px`;
    node.style.left = `${style.left || 0}px`;
    node.style.right = "0";
    node.style.bottom = "0";
  }
}

function normalizeAlign(value) {
  const text = String(value || "").toLowerCase();
  if (text === "center" || text === "centre") {
    return "center";
  }
  if (text === "right") {
    return "right";
  }
  return "left";
}

function normalizeFlexAlign(value) {
  const align = normalizeAlign(value);
  if (align === "right") {
    return "flex-end";
  }
  if (align === "left") {
    return "flex-start";
  }
  return "center";
}

function updateInfoPanel(screen) {
  document.getElementById("infoScreenId").textContent = screen.screen_id || "-";
  document.getElementById("infoFilename").textContent = screen.filename || "-";
  document.getElementById("infoButtonCount").textContent = screen.buttons.length;

  renderList(
    "returnList",
    screen.buttons
      .filter((button) => button.return_value)
      .map((button) => `${stripHtml(button.raw_text || button.text || "-")} = ${button.return_value}`)
  );

  renderList(
    "actionFlagList",
    (screen.action_flags || []).map((flag) => `${flag.tag}.${flag.name} = ${flag.value}`)
  );

  renderFlowList(screen.flow_candidates || []);
}

function renderList(id, items) {
  const list = document.getElementById(id);
  list.innerHTML = "";

  if (!items.length) {
    const li = document.createElement("li");
    li.textContent = "없음";
    list.appendChild(li);
    return;
  }

  for (const item of items) {
    const li = document.createElement("li");
    li.textContent = item;
    list.appendChild(li);
  }
}

function renderFlowList(candidates) {
  const list = document.getElementById("flowList");
  list.innerHTML = "";

  if (!candidates.length) {
    const li = document.createElement("li");
    li.textContent = "후보 없음";
    list.appendChild(li);
    return;
  }

  for (const candidate of candidates) {
    const next = candidate.next_screens && candidate.next_screens.length
      ? candidate.next_screens.join(", ")
      : "-";
    const li = document.createElement("li");
    li.textContent = `type=${candidate.type || candidate.parse_mode || "-"} next=${next}`;
    list.appendChild(li);
  }
}

function appendLog(message) {
  const time = new Date().toLocaleTimeString();
  buttonLog.textContent = `[${time}] ${message}\n\n${buttonLog.textContent}`;
}

function appendFlowLog(message) {
  const time = new Date().toLocaleTimeString();
  flowLog.textContent = `[${time}]\n${message}\n\n${flowLog.textContent}`;
}

function appendFlowDebugSteps(steps) {
  for (const step of steps) {
    console.log(
      "[Flow Debug]",
      `Current Screen=${step.current_screen || "-"}`,
      `Return Value=${step.return_value || "-"}`,
      `Action Flag=${step.action_flag || "-"}`,
      `Next Screen=${step.next_screen || "-"}`
    );
  }
}

function fitScreen() {
  const {width, height} = getOriginalScreenSize();
  if (!atmViewport || !width || !height) {
    return;
  }

  const scale = getFitScale();
  state.zoomMode = "fit";
  state.zoom = scale;
  applyScreenTransform();
  atmViewport.scrollLeft = 0;
  atmViewport.scrollTop = 0;
}

function getFitScale() {
  const {width, height} = getOriginalScreenSize();
  if (!atmViewport || !width || !height) {
    return 1;
  }

  return Math.max(
    0.05,
    Math.min(
      atmViewport.clientWidth / width,
      atmViewport.clientHeight / height
    )
  );
}

function setFitMode() {
  fitScreen();
}

function refreshScreenTransform() {
  if (state.zoomMode === "fit") {
    fitScreen();
  } else {
    clampPan();
    applyScreenTransform();
  }
}

function setZoom(zoom) {
  if (!Number.isFinite(zoom)) {
    return;
  }

  const previousPoint = getScreenPointAtViewportCenter();

  state.zoomMode = "manual";
  state.zoom = clampZoom(zoom);
  applyScreenTransform();
  scrollScreenPointToViewportCenter(previousPoint);
}

function zoomBy(factor, originX, originY) {
  const previousZoom = state.zoom || 1;
  const nextZoom = clampZoom(previousZoom * factor);
  const stageOffset = getStageOffset();
  const screenPoint = {
    x: (atmViewport.scrollLeft + originX - stageOffset.left) / previousZoom,
    y: (atmViewport.scrollTop + originY - stageOffset.top) / previousZoom,
  };

  state.zoomMode = "manual";
  state.zoom = nextZoom;
  applyScreenTransform();
  const nextOffset = getStageOffset();
  atmViewport.scrollLeft = screenPoint.x * nextZoom + nextOffset.left - originX;
  atmViewport.scrollTop = screenPoint.y * nextZoom + nextOffset.top - originY;
}

function clampZoom(zoom) {
  return Math.min(4, Math.max(0.05, zoom));
}

function clampPan() {
  // overflow:auto가 스크롤 범위를 관리하므로 별도 pan 제한은 필요 없습니다.
}

function applyScreenTransform() {
  const {width, height} = getOriginalScreenSize();
  const scaledWidth = width * state.zoom;
  const scaledHeight = height * state.zoom;
  const marginLeft = Math.max((atmViewport.clientWidth - scaledWidth) / 2, 0);
  const marginTop = Math.max((atmViewport.clientHeight - scaledHeight) / 2, 0);

  state.applyingViewerTransform = true;
  try {
    atmStage.style.width = `${scaledWidth}px`;
    atmStage.style.height = `${scaledHeight}px`;
    atmStage.style.marginLeft = `${marginLeft}px`;
    atmStage.style.marginTop = `${marginTop}px`;
    atmScreen.style.width = `${width}px`;
    atmScreen.style.height = `${height}px`;
    atmScreen.style.transform = `scale(${state.zoom})`;
  } finally {
    requestAnimationFrame(() => {
      state.applyingViewerTransform = false;
    });
  }

  logViewerScale({
    width,
    height,
    scaledWidth,
    scaledHeight,
    marginLeft,
    marginTop,
  });
  updateZoomStatus();
  updateZoomButtons();
}

function logViewerScale(metrics) {
  const label = state.zoomMode === "fit" ? "[Viewer Fit]" : "[Viewer Zoom]";
  console.log(
    label,
    `scale=${state.zoom.toFixed(4)}`,
    `preview=${atmViewport.clientWidth}x${atmViewport.clientHeight}`,
    `xml=${metrics.width}x${metrics.height}`,
    `stage=${Math.round(metrics.scaledWidth)}x${Math.round(metrics.scaledHeight)}`,
    `margin=${Math.round(metrics.marginLeft)},${Math.round(metrics.marginTop)}`
  );
}

function getOriginalScreenSize() {
  if (state.currentScreen && state.currentScreen.screen_size) {
    return {
      width: Number(state.currentScreen.screen_size.width) || 1024,
      height: Number(state.currentScreen.screen_size.height) || 768,
    };
  }
  return {
    width: Number.parseFloat(atmScreen.style.width) || 1024,
    height: Number.parseFloat(atmScreen.style.height) || 768,
  };
}

function getStageOffset() {
  return {
    left: Number.parseFloat(atmStage.style.marginLeft) || 0,
    top: Number.parseFloat(atmStage.style.marginTop) || 0,
  };
}

function getScreenPointAtViewportCenter() {
  const offset = getStageOffset();
  const zoom = state.zoom || 1;
  return {
    x: (atmViewport.scrollLeft + atmViewport.clientWidth / 2 - offset.left) / zoom,
    y: (atmViewport.scrollTop + atmViewport.clientHeight / 2 - offset.top) / zoom,
  };
}

function scrollScreenPointToViewportCenter(point) {
  const offset = getStageOffset();
  atmViewport.scrollLeft = point.x * state.zoom + offset.left - atmViewport.clientWidth / 2;
  atmViewport.scrollTop = point.y * state.zoom + offset.top - atmViewport.clientHeight / 2;
}

function updateZoomStatus() {
  if (!state.currentScreen) {
    screenSizeText.textContent = "-";
    return;
  }

  const width = state.currentScreen.screen_size.width;
  const height = state.currentScreen.screen_size.height;
  const zoomPercent = Math.round((state.zoom || 1) * 100);
  screenSizeText.textContent = `Screen ${state.currentScreen.filename} · ${width} x ${height} · Zoom ${zoomPercent}%`;
}

function updateZoomButtons() {
  zoomButtons.forEach((button) => {
    const value = button.dataset.zoom;
    const isActive = value === "fit"
      ? state.zoomMode === "fit"
      : state.zoomMode === "manual" && Math.abs(Number(value) - state.zoom) < 0.01;
    button.classList.toggle("active", isActive);
  });
}

function handlePreviewWheel(event) {
  if (!event.ctrlKey) {
    return;
  }

  event.preventDefault();
  const rect = atmViewport.getBoundingClientRect();
  const originX = event.clientX - rect.left;
  const originY = event.clientY - rect.top;
  const factor = event.deltaY < 0 ? 1.1 : 0.9;
  zoomBy(factor, originX, originY);
}

function startPreviewDrag(event) {
  if (state.resizing || event.button !== 0 || event.target.closest(".atm-button")) {
    return;
  }

  state.draggingPreview = true;
  state.previewDragStartX = event.clientX;
  state.previewDragStartY = event.clientY;
  state.previewStartPanX = atmViewport.scrollLeft;
  state.previewStartPanY = atmViewport.scrollTop;
  atmViewport.classList.add("dragging");
}

function dragPreview(event) {
  if (!state.draggingPreview) {
    return;
  }

  atmViewport.scrollLeft = state.previewStartPanX - (event.clientX - state.previewDragStartX);
  atmViewport.scrollTop = state.previewStartPanY - (event.clientY - state.previewDragStartY);
}

function stopPreviewDrag() {
  state.draggingPreview = false;
  atmViewport.classList.remove("dragging");
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function stripHtml(value) {
  const div = document.createElement("div");
  div.innerHTML = String(value);
  return (div.textContent || div.innerText || "").trim();
}

screenSearch.addEventListener("input", renderScreenList);

boot();
