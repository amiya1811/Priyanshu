/**
 * Main Application Entry — Hydrates Portfolio from SQLite Database (/api/reels),
 * Public Read-Only All Reels Pop-Up, Working Contact API, Light/Dark Theme Toggle,
 * Background Music & Secret Authenticated Studio Settings Console.
 */

(function () {
  const DATA = window.PORTFOLIO_DATA;
  if (!DATA) return;

  let reels = (DATA.videos || []).map((v) => ({
    ...v,
    videoUrl: `/media/video/${encodeURIComponent(v.id)}`,
    thumbUrl: `/media/thumb/${encodeURIComponent(v.id)}`
  }));

  let videoMap = new Map(reels.map((v) => [v.id, v]));
  let currentFilter = "ALL";
  let setVaultFilter = null;
  const ADMIN_TOKEN_KEY = "priyanshu_studio_token";
  const THEME_KEY = "priyanshu_theme";

  function syncMaps() {
    videoMap = new Map(reels.map((v) => [v.id, v]));
    const countEl = document.getElementById("hero-reel-count");
    if (countEl) countEl.textContent = String(reels.length);
  }

  async function loadReelsFromDB() {
    try {
      const res = await fetch("/api/reels", { cache: "no-store" });
      if (!res.ok) return;
      const json = await res.json();
      if (Array.isArray(json.reels) && json.reels.length > 0) {
        reels = json.reels;
        syncMaps();
      }
    } catch (_) {}
  }

  document.addEventListener("DOMContentLoaded", async () => {
    initThemeToggle();
    await loadReelsFromDB();
    syncMaps();

    window.PortfolioPlayer.init(reels);

    const featured = reels.filter((v) => v.ref1Featured);
    window.Carousel3D.init(featured, (id) => window.PortfolioPlayer.openById(id));

    renderRef2Panels();
    renderServices();
    renderCollage();
    renderAllReelsPopup();
    populateResumeModal();
    initBackgroundMusic();
    initStudioSettings();
    bindNavigationAndForms();

    window.PortfolioAnimations.init();
  });

  function refreshAllReelViews() {
    syncMaps();
    window.PortfolioPlayer.setPlaylist(reels);
    const featured = reels.filter((v) => v.ref1Featured);
    window.Carousel3D.updateItems(featured);
    renderAllReelsPopup(currentFilter);
  }

  /* ------------------------------------------------------------------------
     LIGHT / DARK MODE TOGGLE (Default = Light)
     ------------------------------------------------------------------------ */
  function initThemeToggle() {
    const toggleBtn = document.getElementById("theme-toggle");
    const htmlEl = document.documentElement;
    let saved = "light";
    try {
      const stored = localStorage.getItem(THEME_KEY);
      if (stored === "dark" || stored === "light") saved = stored;
    } catch (_) {}

    function applyTheme(theme) {
      htmlEl.setAttribute("data-theme", theme);
      if (toggleBtn) {
        const isDark = theme === "dark";
        toggleBtn.setAttribute("aria-pressed", isDark ? "true" : "false");
        toggleBtn.setAttribute("aria-label", isDark ? "Switch to light mode" : "Switch to dark mode");
        toggleBtn.title = isDark ? "Switch to Light Mode" : "Switch to Dark Mode";
      }
    }

    applyTheme(saved);

    if (toggleBtn) {
      toggleBtn.addEventListener("click", () => {
        const next = htmlEl.getAttribute("data-theme") === "dark" ? "light" : "dark";
        applyTheme(next);
        try {
          localStorage.setItem(THEME_KEY, next);
        } catch (_) {}
      });
    }
  }

  /* ------------------------------------------------------------------------
     2.2 LARGE STACKED STORYTELLING PANELS
     ------------------------------------------------------------------------ */
  function renderRef2Panels() {
    const stack = document.getElementById("ref2-panels-stack");
    if (!stack) return;
    stack.innerHTML = "";

    DATA.ref2Panels.forEach((panel) => {
      const vidObj = videoMap.get(panel.videoId);
      if (!vidObj) return;

      const article = document.createElement("article");
      article.className = "ref2-panel-card";
      article.setAttribute("tabindex", "0");
      article.setAttribute("role", "button");
      article.setAttribute("aria-label", `Play ${vidObj.title}`);
      article.setAttribute("data-cursor", "PLAY");

      const img = document.createElement("img");
      img.src = vidObj.thumbUrl;
      img.alt = vidObj.title;
      img.loading = "lazy";

      const video = document.createElement("video");
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = "none";
      video.poster = vidObj.thumbUrl;

      const scrim = document.createElement("div");
      scrim.className = "ref2-panel-scrim";

      const inner = document.createElement("div");
      inner.className = "ref2-panel-inner";
      inner.innerHTML = `
        <div class="ref2-panel-top">
          <span class="ref2-panel-eyebrow">${panel.eyebrow}</span>
          <span class="ref2-panel-date">${panel.dateMeta}</span>
        </div>
        <div class="ref2-panel-bottom">
          <h3 class="ref2-panel-statement">${panel.statement}</h3>
          <div class="ref2-panel-foot">
            <span class="ref2-panel-tag">${panel.tag}</span>
            <span class="ref2-panel-watch">${vidObj.title} &rarr;</span>
          </div>
        </div>
      `;

      article.append(img, video, scrim, inner);
      window.PortfolioPlayer.attachLazyInlineVideo(article, video, vidObj.videoUrl, true);

      article.addEventListener("click", () => window.PortfolioPlayer.openById(vidObj.id));
      article.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          window.PortfolioPlayer.openById(vidObj.id);
        }
      });

      stack.appendChild(article);
    });
  }

  /* ------------------------------------------------------------------------
     2.3 INTERACTIVE SERVICES + LIVE VIDEO PREVIEW WINDOW
     ------------------------------------------------------------------------ */
  function renderServices() {
    const listEl = document.getElementById("services-list");
    const previewFrame = document.getElementById("service-preview-frame");
    const posterEl = document.getElementById("service-preview-poster");
    const videoEl = document.getElementById("service-preview-video");
    const titleEl = document.getElementById("service-preview-title");
    const captionEl = document.getElementById("service-preview-caption");
    if (!listEl || !previewFrame) return;

    let activeServiceIdx = 0;

    function activateService(idx) {
      activeServiceIdx = idx;
      const srv = DATA.services[idx];
      const vidObj = videoMap.get(srv.videoId);
      if (!vidObj) return;

      listEl.querySelectorAll(".service-item-btn").forEach((btn, i) => {
        btn.classList.toggle("is-active", i === idx);
        btn.setAttribute("aria-selected", i === idx ? "true" : "false");
      });

      posterEl.src = vidObj.thumbUrl;
      posterEl.alt = vidObj.title;
      titleEl.textContent = vidObj.title;
      captionEl.textContent = srv.caption;

      previewFrame.classList.remove("is-playing");
      videoEl.pause();
      videoEl.src = vidObj.videoUrl;
      previewFrame.classList.add("is-playing");
      videoEl.play().catch(() => {});
    }

    listEl.innerHTML = "";
    DATA.services.forEach((srv, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "service-item-btn" + (idx === 0 ? " is-active" : "");
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", idx === 0 ? "true" : "false");
      btn.textContent = srv.label;

      btn.addEventListener("mouseenter", () => activateService(idx));
      btn.addEventListener("click", () => activateService(idx));
      listEl.appendChild(btn);
    });

    previewFrame.addEventListener("click", () => {
      const srv = DATA.services[activeServiceIdx];
      if (srv) window.PortfolioPlayer.openById(srv.videoId);
    });

    previewFrame.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        const srv = DATA.services[activeServiceIdx];
        if (srv) window.PortfolioPlayer.openById(srv.videoId);
      }
    });

    const firstSrv = DATA.services[0];
    const firstVid = videoMap.get(firstSrv.videoId);
    if (firstVid) {
      posterEl.src = firstVid.thumbUrl;
      posterEl.alt = firstVid.title;
      titleEl.textContent = firstVid.title;
      captionEl.textContent = firstSrv.caption;
    }
  }

  /* ------------------------------------------------------------------------
     2.4 CREATIVE COLLAGE WITH EDITORIAL COVER PAGES & LIVE PLAYBACK
     ------------------------------------------------------------------------ */
  function renderCollage() {
    const grid = document.getElementById("editorial-collage");
    if (!grid) return;
    grid.innerHTML = "";

    DATA.collageIds.forEach((id, idx) => {
      const vidObj = videoMap.get(id);
      if (!vidObj) return;

      const tile = document.createElement("div");
      tile.className = "collage-tile";
      tile.setAttribute("tabindex", "0");
      tile.setAttribute("role", "button");
      tile.setAttribute("aria-label", `Play ${vidObj.title}`);
      tile.setAttribute("data-cursor", "PLAY");

      const img = document.createElement("img");
      img.src = vidObj.thumbUrl;
      img.alt = vidObj.title;
      img.loading = "lazy";

      const video = document.createElement("video");
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = "none";
      video.poster = vidObj.thumbUrl;

      const cover = document.createElement("div");
      cover.className = "collage-cover";
      cover.innerHTML = `
        <div class="cover-top">
          <span class="cover-cat">0${idx + 1} &middot; ${vidObj.category}</span>
          <span class="cover-dur">${vidObj.dur}</span>
        </div>
        <div class="cover-bottom">
          <strong class="cover-title">${vidObj.title}</strong>
          <span class="cover-sub">${vidObj.series} &middot; ${vidObj.tools}</span>
        </div>
      `;

      tile.append(img, video, cover);
      window.PortfolioPlayer.attachLazyInlineVideo(tile, video, vidObj.videoUrl, true);

      tile.addEventListener("click", () => window.PortfolioPlayer.openById(vidObj.id));
      tile.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          window.PortfolioPlayer.openById(vidObj.id);
        }
      });

      grid.appendChild(tile);
    });
  }

  /* ------------------------------------------------------------------------
     PUBLIC READ-ONLY ALL REELS POP-UP MODAL
     ------------------------------------------------------------------------ */
  function renderAllReelsPopup(initialFilter = "ALL") {
    const filtersEl = document.getElementById("vault-filters");
    const gridEl = document.getElementById("vault-grid");
    if (!filtersEl || !gridEl) return;

    const categories = ["ALL", "Promotional Ads", "Reels & Shorts", "Motion Graphics", "Branded Content", "Cinematic Edit"];

    function drawCards(filterCat) {
      currentFilter = filterCat;
      const list = filterCat === "ALL"
        ? reels
        : reels.filter((v) => v.category === filterCat);

      gridEl.innerHTML = "";
      list.forEach((vidObj, idx) => {
        const card = document.createElement("article");
        card.className = "vault-card";
        card.setAttribute("tabindex", "0");
        card.setAttribute("role", "button");
        card.setAttribute("aria-label", `Play ${vidObj.title}`);
        card.setAttribute("data-cursor", "PLAY");

        const thumbBox = document.createElement("div");
        thumbBox.className = "vault-thumb-box";

        const img = document.createElement("img");
        img.src = vidObj.thumbUrl;
        img.alt = vidObj.title;
        img.loading = "lazy";

        const video = document.createElement("video");
        video.muted = true;
        video.loop = true;
        video.playsInline = true;
        video.preload = "none";
        video.poster = vidObj.thumbUrl;

        const coverOverlay = document.createElement("div");
        coverOverlay.className = "vault-cover-overlay";
        coverOverlay.innerHTML = `
          <div class="vault-cover-top">
            <span class="vault-cat-chip">${vidObj.category}</span>
            <span class="vault-dur-badge">${vidObj.dur}</span>
          </div>
          <div class="vault-cover-play" aria-hidden="true">&#9654;</div>
          <div class="vault-cover-foot">
            <span class="vault-cover-idx">#${String(idx + 1).padStart(2, "0")}</span>
            <span class="vault-cover-res">${vidObj.res.split(" · ")[0]}</span>
          </div>
        `;

        thumbBox.append(img, video, coverOverlay);

        const body = document.createElement("div");
        body.className = "vault-card-body";
        body.innerHTML = `
          <span class="vault-card-series">${vidObj.series}</span>
          <h4 class="vault-card-title">${vidObj.title}</h4>
          <span class="vault-card-meta">${vidObj.tools}</span>
        `;

        card.append(thumbBox, body);
        window.PortfolioPlayer.attachLazyInlineVideo(card, video, vidObj.videoUrl, false);

        card.addEventListener("click", () => window.PortfolioPlayer.openById(vidObj.id));
        card.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            window.PortfolioPlayer.openById(vidObj.id);
          }
        });

        gridEl.appendChild(card);
      });
    }

    setVaultFilter = (cat) => {
      const targetCat = categories.includes(cat) ? cat : "ALL";
      filtersEl.querySelectorAll(".vault-filter-btn").forEach((b) => {
        const active = b.dataset.filter === targetCat;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", active ? "true" : "false");
      });
      drawCards(targetCat);
    };

    window.PortfolioPlayer.setAllReelsFilterCallback(setVaultFilter);

    filtersEl.innerHTML = "";
    categories.forEach((cat) => {
      const count = cat === "ALL"
        ? reels.length
        : reels.filter((v) => v.category === cat).length;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "vault-filter-btn" + (cat === initialFilter ? " is-active" : "");
      btn.dataset.filter = cat;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", cat === initialFilter ? "true" : "false");
      btn.textContent = `${cat} (${count})`;
      btn.addEventListener("click", () => setVaultFilter(cat));
      filtersEl.appendChild(btn);
    });

    drawCards(initialFilter);
  }

  /* ------------------------------------------------------------------------
     SECRET STUDIO SETTINGS (Email + PIN Auth -> Upload/Edit/Delete + Inbox + Reset PW)
     ------------------------------------------------------------------------ */
  function extractVideoMetadataAndCover(file) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const vid = document.createElement("video");
      vid.muted = true;
      vid.playsInline = true;
      vid.preload = "auto";
      vid.src = url;

      let settled = false;
      const finish = (meta) => {
        if (settled) return;
        settled = true;
        URL.revokeObjectURL(url);
        resolve(meta);
      };

      vid.addEventListener("loadedmetadata", () => {
        const durSec = Number.isFinite(vid.duration) ? vid.duration : 0;
        const m = Math.floor(durSec / 60);
        const s = Math.floor(durSec % 60);
        const durStr = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
        const resStr = vid.videoWidth && vid.videoHeight ? `${vid.videoWidth}×${vid.videoHeight}` : "1080×1920";
        const seekAt = durSec > 1 ? Math.min(durSec * 0.25, 2.0) : 0.1;

        vid.currentTime = seekAt;
        vid.addEventListener("seeked", () => {
          try {
            const canvas = document.createElement("canvas");
            const tw = 720;
            const ratio = vid.videoHeight && vid.videoWidth ? vid.videoHeight / vid.videoWidth : 16 / 9;
            canvas.width = tw;
            canvas.height = Math.round(tw * ratio);
            const ctx = canvas.getContext("2d");
            ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
            canvas.toBlob(
              (blob) => finish({ dur: durStr, res: resStr, coverBlob: blob }),
              "image/jpeg",
              0.88
            );
          } catch (_) {
            finish({ dur: durStr, res: resStr, coverBlob: null });
          }
        }, { once: true });
      });

      vid.addEventListener("error", () => finish({ dur: "00:30", res: "1080×1920", coverBlob: null }));
      setTimeout(() => finish({ dur: "00:30", res: "1080×1920", coverBlob: null }), 5000);
    });
  }

  function initStudioSettings() {
    const openBtn = document.getElementById("open-settings-btn");
    const modal = document.getElementById("settings-modal");
    const backdrop = document.getElementById("settings-backdrop");
    const closeBtn = document.getElementById("settings-close-btn");
    const logoutBtn = document.getElementById("settings-logout-btn");

    const loginForm = document.getElementById("settings-login-form");
    const loginErr = document.getElementById("admin-login-error");
    const consoleView = document.getElementById("settings-console");

    const tabBtns = document.querySelectorAll("[data-settings-tab]");
    const tabPanes = {
      reels: document.getElementById("settings-tab-reels"),
      inbox: document.getElementById("settings-tab-inbox"),
      security: document.getElementById("settings-tab-security")
    };

    const newReelBtn = document.getElementById("admin-new-reel-btn");
    const reelForm = document.getElementById("admin-reel-form");
    const editIdInput = document.getElementById("admin-edit-reel-id");
    const formHeading = document.getElementById("admin-form-heading");
    const videoReqHint = document.getElementById("video-req-hint");
    const cancelReelBtn = document.getElementById("cancel-add-reel-btn");
    const statusEl = document.getElementById("add-reel-status");
    const submitBtn = document.getElementById("submit-add-reel-btn");
    const adminReelsList = document.getElementById("admin-reels-list");
    const adminReelsLabel = document.getElementById("admin-reels-count-label");

    const inboxList = document.getElementById("admin-inbox-list");
    const inboxBadge = document.getElementById("inbox-badge");
    const refreshInboxBtn = document.getElementById("refresh-inbox-btn");

    const resetPwForm = document.getElementById("reset-password-form");
    const secPwStatus = document.getElementById("sec-pw-status");

    if (!modal || !openBtn) return;

    function getToken() {
      try {
        return sessionStorage.getItem(ADMIN_TOKEN_KEY) || "";
      } catch (_) {
        return "";
      }
    }

    function setToken(tok) {
      try {
        if (tok) sessionStorage.setItem(ADMIN_TOKEN_KEY, tok);
        else sessionStorage.removeItem(ADMIN_TOKEN_KEY);
      } catch (_) {}
    }

    function showAuthGate() {
      loginForm.hidden = false;
      consoleView.hidden = true;
      logoutBtn.hidden = true;
      loginErr.textContent = "";
    }

    function showUnlockedConsole() {
      loginForm.hidden = true;
      consoleView.hidden = false;
      logoutBtn.hidden = false;
      renderAdminReelsList();
      loadAdminInbox();
    }

    async function openSettingsModal() {
      modal.hidden = false;
      window.PortfolioPlayer.updateBodyModalLock();
      const tok = getToken();
      if (tok) {
        try {
          const res = await fetch("/api/admin/verify", {
            headers: { "X-Admin-Token": tok }
          });
          if (res.ok) {
            showUnlockedConsole();
            return;
          }
        } catch (_) {}
      }
      setToken("");
      showAuthGate();
      const emailField = document.getElementById("admin-login-email");
      if (emailField) emailField.focus();
    }

    function closeSettingsModal() {
      modal.hidden = true;
      window.PortfolioPlayer.updateBodyModalLock();
    }

    openBtn.addEventListener("click", openSettingsModal);
    closeBtn.addEventListener("click", closeSettingsModal);
    backdrop.addEventListener("click", closeSettingsModal);
    document.addEventListener("keydown", (e) => {
      if (!modal.hidden && e.key === "Escape") closeSettingsModal();
    });

    // Tabs switching
    tabBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.settingsTab;
        tabBtns.forEach((b) => {
          const active = b.dataset.settingsTab === key;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-selected", active ? "true" : "false");
        });
        Object.entries(tabPanes).forEach(([k, pane]) => {
          if (pane) pane.hidden = k !== key;
        });
        if (key === "inbox") loadAdminInbox();
      });
    });

    // Login submit
    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      loginErr.textContent = "";
      const email = document.getElementById("admin-login-email").value.trim();
      const password = document.getElementById("admin-login-pin").value;

      try {
        const res = await fetch("/api/admin/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password })
        });
        const data = await res.json();
        if (!res.ok) {
          loginErr.textContent = data.detail || data.error || "Incorrect email or PIN/password.";
          return;
        }
        setToken(data.token);
        loginForm.reset();
        showUnlockedConsole();
      } catch (_) {
        loginErr.textContent = "Server not reachable. Launch portfolio via server.py.";
      }
    });

    // Logout
    logoutBtn.addEventListener("click", async () => {
      const tok = getToken();
      if (tok) {
        await fetch("/api/admin/logout", {
          method: "POST",
          headers: { "X-Admin-Token": tok }
        }).catch(() => {});
      }
      setToken("");
      showAuthGate();
    });

    // New Reel vs Edit Reel Form
    function openCreateReelForm() {
      editIdInput.value = "";
      reelForm.reset();
      document.getElementById("new-reel-tools").value = "Premiere Pro · After Effects";
      document.getElementById("new-reel-featured").checked = true;
      formHeading.textContent = "UPLOAD NEW REEL";
      videoReqHint.textContent = "*";
      statusEl.textContent = "";
      reelForm.hidden = false;
    }

    function openEditReelForm(vidObj) {
      editIdInput.value = vidObj.id;
      reelForm.reset();
      document.getElementById("new-reel-title").value = vidObj.title;
      document.getElementById("new-reel-series").value = vidObj.series;
      document.getElementById("new-reel-category").value = vidObj.category;
      document.getElementById("new-reel-tools").value = vidObj.tools;
      document.getElementById("new-reel-desc").value = vidObj.desc;
      document.getElementById("new-reel-featured").checked = Boolean(vidObj.ref1Featured);
      formHeading.textContent = `EDIT REEL: ${vidObj.title}`;
      videoReqHint.textContent = "(OPTIONAL — LEAVE BLANK TO KEEP CURRENT)";
      statusEl.textContent = "";
      reelForm.hidden = false;
      reelForm.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    newReelBtn.addEventListener("click", () => {
      if (reelForm.hidden || editIdInput.value) openCreateReelForm();
      else reelForm.hidden = true;
    });

    cancelReelBtn.addEventListener("click", () => {
      reelForm.hidden = true;
      editIdInput.value = "";
      reelForm.reset();
      statusEl.textContent = "";
    });

    async function uploadMediaAsset(kind, fileOrBlob, mimeType, fileName, tok) {
      let usePresigned = false;
      let presignInfo = null;
      try {
        const preRes = await fetch("/api/admin/presign-upload", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Admin-Token": tok
          },
          body: JSON.stringify({ kind, mimeType, fileName })
        });
        if (preRes.ok) {
          presignInfo = await preRes.json();
          if (presignInfo.mode === "presigned") {
            usePresigned = true;
          }
        } else if (preRes.status === 503) {
          const err = await preRes.json().catch(() => ({}));
          throw new Error(err.detail || "Object storage not configured.");
        }
      } catch (err) {
        if (err && err.message && err.message.includes("Object storage")) throw err;
      }

      if (usePresigned && presignInfo) {
        const putRes = await fetch(presignInfo.uploadUrl, {
          method: "PUT",
          headers: { "Content-Type": presignInfo.contentType || mimeType },
          body: fileOrBlob
        });
        if (!putRes.ok) throw new Error(`Direct ${kind} upload to storage failed`);
        return {
          objectKey: presignInfo.objectKey,
          publicUrl: presignInfo.publicUrl,
          byteSize: fileOrBlob.size || 0
        };
      }

      const blobRes = await fetch(`/api/upload-blob?kind=${encodeURIComponent(kind)}`, {
        method: "POST",
        headers: {
          "X-Admin-Token": tok,
          "X-Mime-Type": mimeType
        },
        body: fileOrBlob
      });
      if (!blobRes.ok) throw new Error(`${kind} upload failed`);
      const blobJson = await blobRes.json();
      return { blobId: blobJson.blobId, byteSize: blobJson.byteSize || fileOrBlob.size || 0 };
    }

    reelForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const tok = getToken();
      if (!tok) {
        showAuthGate();
        return;
      }

      const editId = editIdInput.value.trim();
      const videoFile = document.getElementById("new-reel-video").files[0];
      const thumbFile = document.getElementById("new-reel-thumb").files[0];
      const title = document.getElementById("new-reel-title").value.trim();
      const series = document.getElementById("new-reel-series").value.trim() || "New Release";
      const category = document.getElementById("new-reel-category").value;
      const tools = document.getElementById("new-reel-tools").value.trim() || "Premiere Pro · After Effects";
      const desc = document.getElementById("new-reel-desc").value.trim();
      const featured = document.getElementById("new-reel-featured").checked;

      if (!title) {
        statusEl.textContent = "Please enter a title.";
        return;
      }
      if (!editId && !videoFile) {
        statusEl.textContent = "Please select a video file to upload.";
        return;
      }

      submitBtn.disabled = true;
      try {
        let videoUpload = null;
        let thumbUpload = null;
        let dur;
        let resDim;

        if (videoFile) {
          statusEl.textContent = "Inspecting video & generating cover...";
          const probed = await extractVideoMetadataAndCover(videoFile);
          dur = probed.dur;
          resDim = probed.res;

          statusEl.textContent = "Uploading video...";
          videoUpload = await uploadMediaAsset(
            "video",
            videoFile,
            videoFile.type || "video/mp4",
            videoFile.name || "reel.mp4",
            tok
          );

          const coverToUpload = thumbFile || probed.coverBlob;
          if (coverToUpload) {
            statusEl.textContent = "Uploading cover...";
            thumbUpload = await uploadMediaAsset(
              "thumbnail",
              coverToUpload,
              (thumbFile && thumbFile.type) || "image/jpeg",
              (thumbFile && thumbFile.name) || "cover.jpg",
              tok
            );
          }
        } else if (thumbFile) {
          statusEl.textContent = "Uploading updated cover photo...";
          thumbUpload = await uploadMediaAsset(
            "thumbnail",
            thumbFile,
            thumbFile.type || "image/jpeg",
            thumbFile.name || "cover.jpg",
            tok
          );
        }

        statusEl.textContent = editId ? "Updating reel..." : "Saving new reel...";

        const mediaFields = {
          ...(videoUpload && videoUpload.blobId ? { videoBlobId: videoUpload.blobId } : {}),
          ...(videoUpload && videoUpload.publicUrl ? {
            videoKey: videoUpload.objectKey,
            videoUrl: videoUpload.publicUrl,
            videoSize: videoUpload.byteSize
          } : {}),
          ...(thumbUpload && thumbUpload.blobId ? { thumbBlobId: thumbUpload.blobId } : {}),
          ...(thumbUpload && thumbUpload.publicUrl ? {
            thumbKey: thumbUpload.objectKey,
            thumbUrl: thumbUpload.publicUrl,
            thumbSize: thumbUpload.byteSize
          } : {})
        };

        if (editId) {
          const updRes = await fetch(`/api/reels/${encodeURIComponent(editId)}`, {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              "X-Admin-Token": tok
            },
            body: JSON.stringify({
              title,
              series,
              category,
              tools,
              desc,
              ref1Featured: featured,
              ...(dur ? { dur } : {}),
              ...(resDim ? { res: resDim } : {}),
              ...mediaFields
            })
          });
          const updJson = await updRes.json();
          if (!updRes.ok) throw new Error(updJson.detail || updJson.error || "Failed to update reel");
          const { reel } = updJson;
          const bust = `?v=${Date.now()}`;
          if (reel.videoUrl && !reel.videoUrl.includes("?")) reel.videoUrl += bust;
          if (reel.thumbUrl && !reel.thumbUrl.includes("?")) reel.thumbUrl += bust;
          reels = reels.map((r) => (r.id === editId ? reel : r));
        } else {
          const createRes = await fetch("/api/reels", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Admin-Token": tok
            },
            body: JSON.stringify({
              title,
              series,
              category,
              dur: dur || "00:30",
              res: resDim || "1080×1920",
              tools,
              desc: desc || `${title} — edited by Priyanshu Nishad.`,
              ref1Featured: featured,
              ...mediaFields
            })
          });
          const createJson = await createRes.json();
          if (!createRes.ok) throw new Error(createJson.detail || createJson.error || "Failed to create reel");
          const { reel } = createJson;
          reels.unshift(reel);
        }

        refreshAllReelViews();
        renderAdminReelsList();
        renderRef2Panels();
        renderCollage();
        reelForm.hidden = true;
        editIdInput.value = "";
        reelForm.reset();
        statusEl.textContent = "";
      } catch (err) {
        statusEl.textContent = err.message || "Operation failed.";
      } finally {
        submitBtn.disabled = false;
      }
    });

    function renderAdminReelsList() {
      if (!adminReelsList) return;
      if (adminReelsLabel) {
        adminReelsLabel.textContent = `${reels.length} total reels stored in database/portfolio.db`;
      }
      adminReelsList.innerHTML = "";

      reels.forEach((r) => {
        const row = document.createElement("div");
        row.className = "admin-reel-row";
        row.innerHTML = `
          <img src="${r.thumbUrl}" alt="${r.title}" class="admin-reel-thumb" loading="lazy" />
          <div class="admin-reel-info">
            <strong>${r.title}</strong>
            <span>${r.series} &middot; ${r.category} &middot; ${r.dur}${r.ref1Featured ? " &middot; Featured on Home 3D" : ""}</span>
          </div>
          <div class="admin-reel-actions">
            <button type="button" class="admin-edit-btn">EDIT</button>
            <button type="button" class="vault-delete-btn">DELETE</button>
          </div>
        `;

        row.querySelector(".admin-edit-btn").addEventListener("click", () => openEditReelForm(r));
        row.querySelector(".vault-delete-btn").addEventListener("click", async () => {
          const tok = getToken();
          if (!tok) return;
          const res = await fetch(`/api/reels/${encodeURIComponent(r.id)}`, {
            method: "DELETE",
            headers: { "X-Admin-Token": tok }
          });
          if (!res.ok) return;
          reels = reels.filter((item) => item.id !== r.id);
          refreshAllReelViews();
          renderAdminReelsList();
        });

        adminReelsList.appendChild(row);
      });
    }

    async function loadAdminInbox() {
      const tok = getToken();
      if (!tok || !inboxList) return;
      try {
        const res = await fetch("/api/admin/messages", {
          headers: { "X-Admin-Token": tok },
          cache: "no-store"
        });
        if (!res.ok) return;
        const { messages } = await res.json();
        if (inboxBadge) inboxBadge.textContent = messages.length ? `(${messages.length})` : "";
        inboxList.innerHTML = "";
        if (!messages.length) {
          inboxList.innerHTML = `<p class="settings-auth-hint">No inquiries received yet.</p>`;
          return;
        }
        messages.forEach((m) => {
          const card = document.createElement("div");
          card.className = "admin-inbox-card";
          const dateLabel = m.createdAt ? new Date(m.createdAt).toLocaleString() : "";
          card.innerHTML = `
            <div class="admin-inbox-top">
              <strong>${m.email}</strong>
              <span>${dateLabel}</span>
            </div>
            <p class="admin-inbox-msg"></p>
            <div class="admin-reel-actions">
              <a href="mailto:${encodeURIComponent(m.email)}" class="admin-edit-btn">REPLY VIA EMAIL</a>
              <button type="button" class="vault-delete-btn">DELETE</button>
            </div>
          `;
          card.querySelector(".admin-inbox-msg").textContent = m.message;
          card.querySelector(".vault-delete-btn").addEventListener("click", async () => {
            const delRes = await fetch(`/api/admin/messages/${m.id}`, {
              method: "DELETE",
              headers: { "X-Admin-Token": tok }
            });
            if (delRes.ok) loadAdminInbox();
          });
          inboxList.appendChild(card);
        });
      } catch (_) {}
    }

    if (refreshInboxBtn) {
      refreshInboxBtn.addEventListener("click", loadAdminInbox);
    }

    // Change / Reset Password
    if (resetPwForm) {
      resetPwForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        secPwStatus.textContent = "";
        const tok = getToken();
        if (!tok) {
          showAuthGate();
          return;
        }
        const currentPassword = document.getElementById("sec-current-pw").value;
        const newPassword = document.getElementById("sec-new-pw").value;
        const confirmPw = document.getElementById("sec-confirm-pw").value;
        if (newPassword !== confirmPw) {
          secPwStatus.textContent = "New password and confirmation do not match.";
          return;
        }
        if (newPassword.length < 4) {
          secPwStatus.textContent = "Minimum 4 characters required.";
          return;
        }
        try {
          const res = await fetch("/api/admin/change-password", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Admin-Token": tok
            },
            body: JSON.stringify({ currentPassword, newPassword })
          });
          const data = await res.json();
          if (!res.ok) {
            secPwStatus.textContent = data.detail || data.error || "Could not update password.";
            return;
          }
          resetPwForm.reset();
          secPwStatus.textContent = "PIN / Password updated successfully!";
        } catch (_) {
          secPwStatus.textContent = "Server error updating password.";
        }
      });
    }
  }

  /* ------------------------------------------------------------------------
     BACKGROUND MUSIC WIDGET (Muted initially, low 18% volume, continuous loop)
     ------------------------------------------------------------------------ */
  function initBackgroundMusic() {
    const audio = document.getElementById("bg-music-audio");
    const toggle = document.getElementById("bg-music-toggle");
    if (!audio || !toggle) return;

    const BG_VOLUME = 0.18;
    audio.volume = BG_VOLUME;
    audio.loop = true;
    audio.muted = true;

    let userEnabled = false;

    function syncUI(isPlaying) {
      toggle.classList.toggle("is-playing", isPlaying);
      toggle.setAttribute("aria-pressed", isPlaying ? "true" : "false");
      toggle.title = isPlaying ? "Background music (Playing)" : "Background music (Muted)";
    }

    toggle.addEventListener("click", () => {
      userEnabled = !userEnabled;
      if (userEnabled) {
        audio.muted = false;
        audio.volume = BG_VOLUME;
        audio.play().then(() => {
          syncUI(true);
        }).catch(() => {
          userEnabled = false;
          syncUI(false);
        });
      } else {
        audio.pause();
        audio.muted = true;
        syncUI(false);
      }
    });

    window.PortfolioPlayer.setMusicDuckHook((shouldDuck) => {
      if (!userEnabled) return;
      if (shouldDuck) {
        audio.pause();
      } else {
        audio.muted = false;
        audio.volume = BG_VOLUME;
        audio.play().catch(() => {});
      }
    });
  }

  /* ------------------------------------------------------------------------
     RESUME MODAL HYDRATION
     ------------------------------------------------------------------------ */
  function populateResumeModal() {
    const p = DATA.profile;
    const sum = document.getElementById("res-summary");
    const skills = document.getElementById("res-skills");
    const deg = document.getElementById("res-edu-degree");
    const school = document.getElementById("res-edu-school");
    const interests = document.getElementById("res-interests");

    if (sum) sum.textContent = p.summary;
    if (skills) skills.innerHTML = p.skills.map((s) => `<li>${s}</li>`).join("");
    if (deg) deg.textContent = p.education.degree;
    if (school) school.textContent = `${p.education.college} · ${p.education.years}`;
    if (interests) interests.innerHTML = p.interests.map((i) => `<li>${i}</li>`).join("");
  }

  /* ------------------------------------------------------------------------
     NAVIGATION, MOBILE DRAWER, ALL REELS TRIGGERS & WORKING CONTACT FORM
     ------------------------------------------------------------------------ */
  function bindNavigationAndForms() {
    const mobileBtn = document.getElementById("mobile-menu-btn");
    const mobileDrawer = document.getElementById("mobile-drawer");

    function closeMobileDrawer() {
      if (!mobileDrawer || !mobileBtn) return;
      mobileDrawer.hidden = true;
      mobileBtn.classList.remove("is-open");
      mobileBtn.setAttribute("aria-expanded", "false");
    }

    if (mobileBtn && mobileDrawer) {
      mobileBtn.addEventListener("click", () => {
        const nextOpen = mobileDrawer.hidden;
        mobileDrawer.hidden = !nextOpen;
        mobileBtn.classList.toggle("is-open", nextOpen);
        mobileBtn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
      });
    }

    document.querySelectorAll("[data-scroll-to]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.preventDefault();
        closeMobileDrawer();
        const dest = el.getAttribute("data-scroll-to");
        window.PortfolioAnimations.scrollToTarget(dest);
      });
    });

    [
      "nav-all-reels-btn",
      "hero-open-all-reels",
      "collage-open-all-reels",
      "mobile-all-reels-btn"
    ].forEach((id) => {
      const btn = document.getElementById(id);
      if (btn) {
        btn.addEventListener("click", () => {
          closeMobileDrawer();
          window.PortfolioPlayer.openAllReels("ALL");
        });
      }
    });

    document.querySelectorAll("[data-filter-popup]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const filter = btn.getAttribute("data-filter-popup") || "ALL";
        window.PortfolioPlayer.openAllReels(filter);
      });
    });

    ["open-resume-btn", "footer-open-resume", "mobile-resume-btn"].forEach((id) => {
      const btn = document.getElementById(id);
      if (btn) {
        btn.addEventListener("click", () => {
          closeMobileDrawer();
          window.PortfolioPlayer.openResume();
        });
      }
    });

    const copyBtn = document.getElementById("copy-email-btn");
    if (copyBtn) {
      copyBtn.addEventListener("click", () => {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(DATA.profile.email).then(() => {
            copyBtn.textContent = "COPIED";
            setTimeout(() => {
              copyBtn.textContent = "COPY";
            }, 1800);
          }).catch(() => {});
        }
      });
    }

    // Contact Me -> saves straight to SQLite contact_messages via POST /api/contact
    const form = document.getElementById("contact-form");
    const feedback = document.getElementById("contact-feedback");
    const submitContactBtn = document.getElementById("contact-submit-btn");
    if (form) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const email = document.getElementById("contact-email").value.trim();
        const message = document.getElementById("contact-message").value.trim();
        if (!email || !message) {
          feedback.textContent = "Please enter both your email address and a brief message.";
          return;
        }

        if (submitContactBtn) submitContactBtn.disabled = true;
        feedback.textContent = "Sending message...";
        try {
          const res = await fetch("/api/contact", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, message })
          });
          const data = await res.json();
          if (!res.ok) {
            feedback.textContent = data.detail || data.error || "Please check your email and message.";
            return;
          }
          feedback.innerHTML = `Message sent and saved for Priyanshu! Need urgent reply? Call <a href="tel:+919113846754">${DATA.profile.phone}</a>.`;
          form.reset();
        } catch (_) {
          const subject = encodeURIComponent(`Video Editing Inquiry from ${email}`);
          const body = encodeURIComponent(`From: ${email}\n\n${message}`);
          feedback.innerHTML = `Saved locally failed — <a href="mailto:${DATA.profile.email}?subject=${subject}&body=${body}">click here to send via your email app</a>.`;
        } finally {
          if (submitContactBtn) submitContactBtn.disabled = false;
        }
      });
    }
  }
})();
