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

  function formatTime(sec) {
    if (!Number.isFinite(sec)) return "00:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function init(videos) {
    playlist = videos.slice();
    bindVideoEvents();
    bindAllReelsEvents();
    bindResumeEvents();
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
    const thumbSrc = item.thumbUrl || "";
    const videoSrc = item.videoUrl || "";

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

  function attachLazyInlineVideo(containerEl, videoEl, videoUrl, autoPlayInView = false) {
    if (!videoUrl || !videoEl) return;
    let loaded = false;

    const ensureAndPlay = () => {
      if (!loaded) {
        videoEl.src = videoUrl;
        loaded = true;
      }
      containerEl.classList.add("is-playing");
      const p = videoEl.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    };

    const stopPlayback = () => {
      containerEl.classList.remove("is-playing");
      videoEl.pause();
    };

    containerEl.addEventListener("mouseenter", ensureAndPlay);
    containerEl.addEventListener("mouseleave", stopPlayback);

    if (autoPlayInView && "IntersectionObserver" in window) {
      const io = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting && entry.intersectionRatio >= 0.18) {
              ensureAndPlay();
            } else if (!entry.isIntersecting) {
              stopPlayback();
            }
          });
        },
        { threshold: [0.05, 0.18] }
      );
      io.observe(containerEl);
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
    attachLazyInlineVideo
  };
})();
