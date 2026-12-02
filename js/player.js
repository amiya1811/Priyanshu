/**
 * Cinematic Video Player Modal, All Reels Pop-Up Modal, Resume Drawer,
 * Settings Modal Scroll Lock & Lazy Inline Video Helper.
 */

window.PortfolioPlayer = (function () {
  const modal = document.getElementById("video-modal");
  const backdrop = document.getElementById("modal-backdrop");
  const closeBtn = document.getElementById("modal-close-btn");
  const prevBtn = document.getElementById("modal-prev-btn");
  const nextBtn = document.getElementById("modal-next-btn");
  const videoEl = document.getElementById("modal-video");
  const placeholderStage = document.getElementById("modal-placeholder");
  const placeholderTitle = document.getElementById("modal-placeholder-title");
  const controlsBar = document.getElementById("modal-controls");
  const playBtn = document.getElementById("player-play-btn");
  const seekBar = document.getElementById("player-seek");
  const timeLabel = document.getElementById("player-time");
  const muteBtn = document.getElementById("player-mute-btn");
  const fsBtn = document.getElementById("player-fs-btn");

  const titleEl = document.getElementById("modal-video-title");
  const seriesEl = document.getElementById("modal-video-series");
  const descEl = document.getElementById("modal-video-desc");
  const toolsEl = document.getElementById("modal-video-tools");
  const resEl = document.getElementById("modal-video-res");
  const durEl = document.getElementById("modal-video-dur");

  const allReelsModal = document.getElementById("all-reels-modal");
  const allReelsBackdrop = document.getElementById("all-reels-backdrop");
  const allReelsCloseBtn = document.getElementById("all-reels-close-btn");

  const resumeModal = document.getElementById("resume-modal");
  const resumeBackdrop = document.getElementById("resume-backdrop");
  const resumeCloseBtn = document.getElementById("resume-close-btn");

  const settingsModal = document.getElementById("settings-modal");

  let playlist = [];
  let currentIndex = 0;
  let lastTriggerEl = null;
  let onAllReelsFilterCb = null;
  let musicDuckHook = null;

  let activeInlineEntry = null;
  const inlineEntries = new Map();
  const visibleInlineRatios = new Map();
  let sharedInlineObserver = null;
  let globalEventsBound = false;

  function mediaHelper() {
    return window.PortfolioMedia || null;
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec)) return "00:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function pauseAllInlineVideos(excludeVideoEl = null) {
    inlineEntries.forEach((entry) => {
      if (!entry.containerEl.isConnected) {
        if (sharedInlineObserver) sharedInlineObserver.unobserve(entry.containerEl);
        inlineEntries.delete(entry.containerEl);
        visibleInlineRatios.delete(entry.containerEl);
        return;
      }
      if (excludeVideoEl && entry.videoEl === excludeVideoEl) return;
      stopInlineEntry(entry, false);
    });
    if (activeInlineEntry && activeInlineEntry.videoEl !== excludeVideoEl) {
      activeInlineEntry = null;
    }
  }

  function stopInlineEntry(entry, shouldDetach = false) {
    if (!entry) return;
    entry.containerEl.classList.remove("is-playing", "is-buffering");
    try {
      if (!entry.videoEl.paused) entry.videoEl.pause();
    } catch (_) {}
    if (shouldDetach && entry.loaded) {
      try {
        entry.videoEl.removeAttribute("src");
        entry.videoEl.load();
      } catch (_) {}
      entry.loaded = false;
    }
    if (activeInlineEntry === entry) {
      activeInlineEntry = null;
    }
  }

  function playInlineEntry(entry) {
    if (!entry || !entry.url || entry.errored || document.hidden) return;
    const anyBlockingModal =
      (modal && !modal.hidden) ||
      (resumeModal && !resumeModal.hidden) ||
      (settingsModal && !settingsModal.hidden);
    if (anyBlockingModal) return;

    if (activeInlineEntry && activeInlineEntry !== entry) {
      stopInlineEntry(activeInlineEntry, false);
    }

    if (!entry.loaded) {
      entry.videoEl.preload = "metadata";
      entry.videoEl.src = entry.url;
      entry.loaded = true;
    }

    activeInlineEntry = entry;
    if (entry.videoEl.readyState >= 2) {
      entry.containerEl.classList.add("is-playing");
    }
    const p = entry.videoEl.play();
    if (p && typeof p.catch === "function") p.catch(() => {});
  }

  function pickMostVisibleInlineVideo() {
    if (document.hidden) return;
    const anyModalOpen = document.body.classList.contains("modal-open");
    if (anyModalOpen) return;

    let bestEntry = null;
    let bestRatio = 0.28;

    visibleInlineRatios.forEach((ratio, el) => {
      if (!el.isConnected) {
        visibleInlineRatios.delete(el);
        inlineEntries.delete(el);
        if (sharedInlineObserver) sharedInlineObserver.unobserve(el);
        return;
      }
      const entry = inlineEntries.get(el);
      if (!entry || !entry.autoPlayInView || entry.errored) return;
      if (ratio > bestRatio) {
        bestRatio = ratio;
        bestEntry = entry;
      }
    });

    if (bestEntry) {
      playInlineEntry(bestEntry);
    } else if (activeInlineEntry && activeInlineEntry.autoPlayInView) {
      stopInlineEntry(activeInlineEntry, false);
    }
  }

  function getSharedInlineObserver() {
    if (sharedInlineObserver || !("IntersectionObserver" in window)) return sharedInlineObserver;
    sharedInlineObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((ioEntry) => {
          const el = ioEntry.target;
          const entry = inlineEntries.get(el);
          if (!el.isConnected || !entry) {
            sharedInlineObserver.unobserve(el);
            visibleInlineRatios.delete(el);
            inlineEntries.delete(el);
            return;
          }
          if (ioEntry.isIntersecting) {
            visibleInlineRatios.set(el, ioEntry.intersectionRatio);
          } else {
            visibleInlineRatios.delete(el);
            stopInlineEntry(entry, true);
          }
        });
        pickMostVisibleInlineVideo();
      },
      { threshold: [0, 0.25, 0.45, 0.7] }
    );
    return sharedInlineObserver;
  }

  function bindGlobalVideoCoordinator() {
    if (globalEventsBound) return;
    globalEventsBound = true;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        pauseAllInlineVideos();
        if (videoEl && !videoEl.paused) videoEl.pause();
      } else {
        pickMostVisibleInlineVideo();
      }
    });
  }

  function init(videos) {
    playlist = videos.slice();
    bindVideoEvents();
    bindAllReelsEvents();
    bindResumeEvents();
    bindGlobalVideoCoordinator();
  }

  function setPlaylist(videos) {
    playlist = videos.slice();
  }

  function setMusicDuckHook(fn) {
    musicDuckHook = fn;
  }

  function updateBodyModalLock() {
    const anyOpen =
      (modal && !modal.hidden) ||
      (allReelsModal && !allReelsModal.hidden) ||
      (resumeModal && !resumeModal.hidden) ||
      (settingsModal && !settingsModal.hidden);

    document.body.classList.toggle("modal-open", Boolean(anyOpen));
    if (anyOpen) {
      pauseAllInlineVideos();
      if (window.Carousel3D && window.Carousel3D.pauseAllVideos) {
        window.Carousel3D.pauseAllVideos(false);
      }
    } else {
      pickMostVisibleInlineVideo();
      if (window.Carousel3D && window.Carousel3D.requestSync) {
        window.Carousel3D.requestSync();
      }
    }
    if (window.PortfolioAnimations && window.PortfolioAnimations.pauseScroll) {
      window.PortfolioAnimations.pauseScroll(Boolean(anyOpen));
    }
  }

  function bindVideoEvents() {
    if (!modal || !videoEl) return;

    closeBtn.addEventListener("click", closeVideo);
    backdrop.addEventListener("click", closeVideo);

    prevBtn.addEventListener("click", () => stepVideo(-1));
    nextBtn.addEventListener("click", () => stepVideo(1));

    playBtn.addEventListener("click", togglePlay);
    videoEl.addEventListener("click", togglePlay);

    muteBtn.addEventListener("click", () => {
      videoEl.muted = !videoEl.muted;
      muteBtn.textContent = videoEl.muted ? "MUTED" : "SOUND";
    });

    fsBtn.addEventListener("click", () => {
      const box = videoEl.parentElement;
      if (!document.fullscreenElement && box.requestFullscreen) {
        box.requestFullscreen().catch(() => {});
      } else if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
    });

    videoEl.addEventListener("loadedmetadata", () => {
      timeLabel.textContent = `00:00 / ${formatTime(videoEl.duration)}`;
    });

    videoEl.addEventListener("timeupdate", () => {
      if (!videoEl.duration) return;
      seekBar.value = String((videoEl.currentTime / videoEl.duration) * 100);
      timeLabel.textContent = `${formatTime(videoEl.currentTime)} / ${formatTime(videoEl.duration)}`;
    });

    videoEl.addEventListener("play", () => {
      playBtn.innerHTML = "&#10074;&#10074;";
    });

    videoEl.addEventListener("pause", () => {
      playBtn.innerHTML = "&#9654;";
    });

    videoEl.addEventListener("waiting", () => {
      videoEl.classList.add("is-buffering");
    });

    videoEl.addEventListener("playing", () => {
      videoEl.classList.remove("is-buffering");
    });

    videoEl.addEventListener("error", () => {
      videoEl.classList.remove("is-buffering");
    });

    videoEl.addEventListener("ended", () => {
      playBtn.innerHTML = "&#9654;";
    });

    seekBar.addEventListener("input", () => {
      if (!videoEl.duration) return;
      videoEl.currentTime = (Number(seekBar.value) / 100) * videoEl.duration;
    });

    document.addEventListener("keydown", (e) => {
      if (!modal.hidden) {
        if (e.key === "Escape") closeVideo();
        else if (e.key === "ArrowLeft") stepVideo(-1);
        else if (e.key === "ArrowRight") stepVideo(1);
        else if (e.key === " " && document.activeElement !== playBtn) {
          e.preventDefault();
          togglePlay();
        }
      } else if (allReelsModal && !allReelsModal.hidden && e.key === "Escape") {
        closeAllReels();
      } else if (resumeModal && !resumeModal.hidden && e.key === "Escape") {
        closeResume();
      }
    });
  }

  function togglePlay() {
    if (!videoEl.getAttribute("src")) return;
    if (videoEl.paused) {
      videoEl.play().catch(() => {});
    } else {
      videoEl.pause();
    }
  }

  function loadByIndex(idx) {
    if (!playlist.length) return;
    currentIndex = (idx + playlist.length) % playlist.length;
    const item = playlist[currentIndex];
    const media = mediaHelper();
    const rawThumb = item.thumbUrl || "";
    const rawVideo = item.videoUrl || "";
    const thumbSrc = rawThumb
      ? (media ? media.optimizeImageUrl(rawThumb, 960) : rawThumb)
      : (media && rawVideo ? media.deriveVideoPosterUrl(rawVideo, 960) : "");
    const videoSrc = media ? media.optimizeVideoUrl(rawVideo, "modal") : rawVideo;

    seriesEl.textContent = `${item.series} · ${item.category}`;
    titleEl.textContent = item.title;
    descEl.textContent = item.desc;
    toolsEl.textContent = item.tools;
    resEl.textContent = item.res;
    durEl.textContent = item.dur;

    seekBar.value = "0";
    timeLabel.textContent = `00:00 / ${item.dur}`;

    if (!videoSrc) {
      videoEl.pause();
      videoEl.removeAttribute("src");
      videoEl.removeAttribute("poster");
      videoEl.load();
      videoEl.hidden = true;
      if (controlsBar) controlsBar.hidden = true;
      if (placeholderTitle) placeholderTitle.textContent = item.title;
      if (placeholderStage) placeholderStage.hidden = false;
      return;
    }

    if (placeholderStage) placeholderStage.hidden = true;
    videoEl.hidden = false;
    if (controlsBar) controlsBar.hidden = false;

    if (thumbSrc) videoEl.poster = thumbSrc;
    else videoEl.removeAttribute("poster");
    videoEl.preload = "metadata";
    videoEl.src = videoSrc;
    videoEl.muted = false;
    muteBtn.textContent = "SOUND";
    videoEl.load();
    videoEl.play().catch(() => {
      videoEl.muted = true;
      muteBtn.textContent = "MUTED";
      videoEl.play().catch(() => {});
    });
  }

  function openById(id) {
    const idx = playlist.findIndex((v) => v.id === id);
    if (idx === -1) return;
    lastTriggerEl = document.activeElement;
    modal.hidden = false;
    updateBodyModalLock();
    if (musicDuckHook) musicDuckHook(true);
    loadByIndex(idx);

    if (window.gsap) {
      gsap.fromTo(
        modal.querySelector(".video-modal-dialog"),
        { opacity: 0, y: 24, scale: 0.96 },
        { opacity: 1, y: 0, scale: 1, duration: 0.38, ease: "power3.out" }
      );
    }
    closeBtn.focus();
  }

  function stepVideo(dir) {
    loadByIndex(currentIndex + dir);
  }

  function closeVideo() {
    if (modal.hidden) return;
    videoEl.pause();
    videoEl.removeAttribute("src");
    videoEl.load();
    modal.hidden = true;
    updateBodyModalLock();
    if (musicDuckHook) musicDuckHook(false);
    if (lastTriggerEl && typeof lastTriggerEl.focus === "function") {
      lastTriggerEl.focus();
    }
  }

  function bindAllReelsEvents() {
    if (!allReelsModal) return;
    allReelsCloseBtn.addEventListener("click", closeAllReels);
    allReelsBackdrop.addEventListener("click", closeAllReels);
  }

  function setAllReelsFilterCallback(cb) {
    onAllReelsFilterCb = cb;
  }

  function openAllReels(filterCat = "ALL") {
    if (!allReelsModal) return;
    if (onAllReelsFilterCb) onAllReelsFilterCb(filterCat);
    lastTriggerEl = document.activeElement;
    allReelsModal.hidden = false;
    updateBodyModalLock();

    if (window.gsap) {
      gsap.fromTo(
        allReelsModal.querySelector(".all-reels-dialog"),
        { opacity: 0, y: 28, scale: 0.97 },
        { opacity: 1, y: 0, scale: 1, duration: 0.4, ease: "power3.out" }
      );
    }
    allReelsCloseBtn.focus();
  }

  function closeAllReels() {
    if (!allReelsModal || allReelsModal.hidden) return;
    allReelsModal.querySelectorAll("video").forEach((v) => v.pause());
    allReelsModal.hidden = true;
    updateBodyModalLock();
    if (lastTriggerEl && typeof lastTriggerEl.focus === "function") {
      lastTriggerEl.focus();
    }
  }

  function bindResumeEvents() {
    if (!resumeModal) return;
    resumeCloseBtn.addEventListener("click", closeResume);
    resumeBackdrop.addEventListener("click", closeResume);
  }

  function openResume() {
    if (!resumeModal) return;
    lastTriggerEl = document.activeElement;
    resumeModal.hidden = false;
    updateBodyModalLock();
    if (window.gsap) {
      gsap.fromTo(
        resumeModal.querySelector(".resume-modal-card"),
        { opacity: 0, y: 24 },
        { opacity: 1, y: 0, duration: 0.36, ease: "power3.out" }
      );
    }
    resumeCloseBtn.focus();
  }

  function closeResume() {
    if (!resumeModal || resumeModal.hidden) return;
    resumeModal.hidden = true;
    updateBodyModalLock();
    if (lastTriggerEl && typeof lastTriggerEl.focus === "function") {
      lastTriggerEl.focus();
    }
  }

  function attachLazyInlineVideo(containerEl, videoEl, videoUrl, autoPlayInView = false, preset = "inline") {
    if (!videoUrl || !videoEl || !containerEl) return;
    const media = mediaHelper();
    const optimizedUrl = media ? media.optimizeVideoUrl(videoUrl, preset) : videoUrl;

    videoEl.preload = "none";
    const entry = {
      containerEl,
      videoEl,
      url: optimizedUrl,
      autoPlayInView: Boolean(autoPlayInView),
      loaded: false,
      errored: false
    };

    inlineEntries.set(containerEl, entry);

    videoEl.addEventListener("playing", () => {
      entry.containerEl.classList.add("is-playing");
      entry.containerEl.classList.remove("is-buffering");
    });

    videoEl.addEventListener("waiting", () => {
      entry.containerEl.classList.add("is-buffering");
    });

    videoEl.addEventListener("error", () => {
      entry.errored = true;
      stopInlineEntry(entry, true);
    });

    containerEl.addEventListener("mouseenter", () => playInlineEntry(entry));
    containerEl.addEventListener("mouseleave", () => {
      if (!entry.autoPlayInView) {
        stopInlineEntry(entry, false);
      } else {
        pickMostVisibleInlineVideo();
      }
    });

    if (autoPlayInView) {
      const io = getSharedInlineObserver();
      if (io) io.observe(containerEl);
    }
  }

  return {
    init,
    setPlaylist,
    openById,
    openAllReels,
    closeAllReels,
    setAllReelsFilterCallback,
    setMusicDuckHook,
    updateBodyModalLock,
    openResume,
    closeVideo,
    closeResume,
    attachLazyInlineVideo,
    pauseAllInlineVideos
  };
})();
