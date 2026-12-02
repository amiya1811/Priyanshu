/**
 * Motion Choreography:
 * - Odometer 000% -> 100% + Circular 3D Ring Assembly -> Sky Reveal -> Ring Unfold
 * - Lenis Smooth Scroll + Bidirectional Pinned Ref1->Ref2 Morph
 * - Sky Particles, Custom Cursor & Magnetic UI
 */

window.PortfolioAnimations = (function () {
  let lenis = null;
  let scrollPaused = false;
  let cursorWake = null;
  let particlesWake = null;
  const cleanupCallbacks = [];
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function init() {
    initCursor();
    initMagneticButtons();
    initSkyParticles();
    runPreloader(() => {
      initSmoothScroll();
      initScrollChoreography();
    });
  }

  function initCursor() {
    if (reducedMotion || window.matchMedia("(pointer: coarse)").matches || window.innerWidth <= 768) return;
    const dot = document.getElementById("cursor-dot");
    const ring = document.getElementById("cursor-ring");
    const label = document.getElementById("cursor-label");
    if (!dot || !ring) return;

    let vwDesktop = window.innerWidth > 768;
    let mx = window.innerWidth / 2;
    let my = window.innerHeight / 2;
    let rx = mx;
    let ry = my;
    let shown = false;
    let rafId = null;
    let lastTarget = null;
    let lastCursorText = "";

    const stopCursorLoop = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const follow = () => {
      rafId = null;
      if (!shown || document.hidden || !vwDesktop) return;
      const dx = mx - rx;
      const dy = my - ry;
      rx += dx * 0.16;
      ry += dy * 0.16;
      ring.style.transform = `translate3d(${rx.toFixed(1)}px, ${ry.toFixed(1)}px, 0)`;
      if (Math.abs(dx) > 0.25 || Math.abs(dy) > 0.25) {
        rafId = requestAnimationFrame(follow);
      } else {
        rx = mx;
        ry = my;
        ring.style.transform = `translate3d(${rx.toFixed(1)}px, ${ry.toFixed(1)}px, 0)`;
      }
    };

    const wakeCursorLoop = () => {
      if (!rafId && shown && !document.hidden && vwDesktop) {
        rafId = requestAnimationFrame(follow);
      }
    };
    cursorWake = wakeCursorLoop;

    const onResize = () => {
      vwDesktop = window.innerWidth > 768;
      if (!vwDesktop) {
        document.body.classList.remove("has-custom-cursor", "cursor-active");
        shown = false;
        stopCursorLoop();
      }
    };

    const onTouchStart = () => {
      document.body.classList.remove("has-custom-cursor", "cursor-active");
      shown = false;
      stopCursorLoop();
    };

    const onMouseMove = (e) => {
      if (!vwDesktop) return;
      mx = e.clientX;
      my = e.clientY;
      if (!shown) {
        rx = mx;
        ry = my;
        ring.style.transform = `translate3d(${rx.toFixed(1)}px, ${ry.toFixed(1)}px, 0)`;
        document.body.classList.add("has-custom-cursor");
        shown = true;
      }
      dot.style.transform = `translate3d(${mx}px, ${my}px, 0)`;
      wakeCursorLoop();

      if (e.target !== lastTarget) {
        lastTarget = e.target;
        const hit = e.target && e.target.closest ? e.target.closest("[data-cursor]") : null;
        const nextText = hit ? (hit.getAttribute("data-cursor") || "") : "";
        if (nextText) {
          document.body.classList.add("cursor-active");
          if (label && lastCursorText !== nextText) {
            label.textContent = nextText;
            lastCursorText = nextText;
          }
        } else {
          document.body.classList.remove("cursor-active");
          if (label && lastCursorText !== "") {
            label.textContent = "";
            lastCursorText = "";
          }
        }
      }
    };

    const onMouseLeave = () => {
      document.body.classList.remove("has-custom-cursor", "cursor-active");
      shown = false;
      lastTarget = null;
      lastCursorText = "";
      if (label) label.textContent = "";
      stopCursorLoop();
    };

    const onScrollResetCursor = () => {
      if (!lastTarget && !lastCursorText) return;
      document.body.classList.remove("cursor-active");
      lastTarget = null;
      lastCursorText = "";
      if (label) label.textContent = "";
    };

    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("mousemove", onMouseMove, { passive: true });
    window.addEventListener("scroll", onScrollResetCursor, { passive: true });
    document.addEventListener("mouseleave", onMouseLeave);

    cleanupCallbacks.push(() => {
      stopCursorLoop();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("scroll", onScrollResetCursor);
      document.removeEventListener("mouseleave", onMouseLeave);
    });
  }

  function initMagneticButtons() {
    if (reducedMotion || window.matchMedia("(pointer: coarse)").matches) return;
    document.querySelectorAll(".magnetic").forEach((el) => {
      let cachedRect = null;
      const onEnter = () => {
        if (window.innerWidth <= 768) return;
        cachedRect = el.getBoundingClientRect();
      };
      const onMove = (e) => {
        if (window.innerWidth <= 768) return;
        const r = cachedRect || (cachedRect = el.getBoundingClientRect());
        const dx = (e.clientX - (r.left + r.width / 2)) * 0.24;
        const dy = (e.clientY - (r.top + r.height / 2)) * 0.24;
        el.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
      };
      const onLeave = () => {
        cachedRect = null;
        el.style.transform = "translate3d(0, 0, 0)";
      };
      el.addEventListener("mouseenter", onEnter, { passive: true });
      el.addEventListener("mousemove", onMove, { passive: true });
      el.addEventListener("mouseleave", onLeave);
    });
  }

  function initSkyParticles() {
    const canvas = document.getElementById("sky-particles");
    if (!canvas || reducedMotion) return;
    const ctx = canvas.getContext("2d");
    const heroStage = document.getElementById("hero-transition-stage");
    const motes = [];
    const MOTE_COUNT = 22;
    let heroVisible = true;
    let rafId = null;
    let resizeTimer = null;

    function resize() {
      canvas.width = canvas.offsetWidth || window.innerWidth;
      canvas.height = canvas.offsetHeight || window.innerHeight;
    }
    resize();

    const onResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(resize, 140);
    };
    window.addEventListener("resize", onResize, { passive: true });

    const palette = [
      "rgba(255, 232, 168, 0.72)",
      "rgba(255, 200, 145, 0.58)",
      "rgba(225, 112, 92, 0.45)",
      "rgba(255, 255, 255, 0.65)"
    ];

    for (let i = 0; i < MOTE_COUNT; i++) {
      motes.push({
        x: Math.random() * canvas.width,
        y: Math.random() * canvas.height,
        vx: (Math.random() - 0.3) * 0.42,
        vy: (Math.random() - 0.5) * 0.28,
        w: 2.5 + Math.random() * 4.5,
        h: 1.5 + Math.random() * 2.5,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 0.03,
        color: palette[i % palette.length]
      });
    }

    function stopParticles() {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    }

    function shouldDraw() {
      return heroVisible && !document.hidden && !scrollPaused;
    }

    function draw() {
      rafId = null;
      if (!shouldDraw()) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const m of motes) {
        m.x += m.vx;
        m.y += m.vy;
        m.rot += m.vrot;
        if (m.x > canvas.width + 12) m.x = -12;
        if (m.x < -12) m.x = canvas.width + 12;
        if (m.y > canvas.height + 12) m.y = -12;
        if (m.y < -12) m.y = canvas.height + 12;

        ctx.save();
        ctx.translate(m.x, m.y);
        ctx.rotate(m.rot);
        ctx.fillStyle = m.color;
        ctx.beginPath();
        ctx.ellipse(0, 0, m.w, m.h, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      rafId = requestAnimationFrame(draw);
    }

    const wakeParticles = () => {
      if (!rafId && shouldDraw()) {
        rafId = requestAnimationFrame(draw);
      }
    };
    particlesWake = wakeParticles;

    let heroObserver = null;
    if (heroStage && "IntersectionObserver" in window) {
      heroObserver = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            heroVisible = entry.isIntersecting;
            if (heroVisible) wakeParticles();
            else stopParticles();
          });
        },
        { threshold: 0.02 }
      );
      heroObserver.observe(heroStage);
    }

    const onVisibility = () => {
      if (document.hidden) stopParticles();
      else wakeParticles();
    };
    document.addEventListener("visibilitychange", onVisibility);

    cleanupCallbacks.push(() => {
      stopParticles();
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
      if (heroObserver) heroObserver.disconnect();
    });

    wakeParticles();
  }

  /* ------------------------------------------------------------------------
     ODOMETER ROLLING DIGITS + CIRCULAR PRELOADER -> SKY REVEAL -> RING UNFOLD
     ------------------------------------------------------------------------ */
  function setOdometer(val) {
    const odoH = document.getElementById("odo-h");
    const odoT = document.getElementById("odo-t");
    const odoO = document.getElementById("odo-o");
    if (!odoH || !odoT || !odoO) return;

    const clamped = Math.max(0, Math.min(100, val));
    // Smooth vertical digit rolling matching Reference 1 frames 0.5s - 1.25s
    const hShift = clamped >= 98 ? Math.min(1, (clamped - 98) / 2) : 0;
    const tShift = clamped / 10;
    const oShift = (clamped % 10) + (clamped >= 100 ? 10 : 0);

    odoH.style.transform = `translate3d(0, ${-hShift}em, 0)`;
    odoT.style.transform = `translate3d(0, ${-Math.min(10, tShift)}em, 0)`;
    odoO.style.transform = `translate3d(0, ${-(clamped >= 100 ? 10 : oShift)}em, 0)`;
  }

  function runPreloader(onComplete) {
    const preBg = document.getElementById("preloader-bg");
    const preUi = document.getElementById("preloader-ui");
    const skipBtn = document.getElementById("skip-loader-btn");
    const ref1Bottom = document.getElementById("ref1-bottom-bar");
    const mainNav = document.getElementById("ref2-nav");
    const mobileCtrl = document.getElementById("ref1-mobile-controls");

    if (reducedMotion || !window.gsap) {
      if (preBg) preBg.style.display = "none";
      if (preUi) preUi.style.display = "none";
      if (ref1Bottom) ref1Bottom.style.opacity = "1";
      if (mainNav) mainNav.classList.add("is-visible");
      if (mobileCtrl) mobileCtrl.classList.add("is-ready");
      setOdometer(100);
      window.Carousel3D.setLoadProgress(1);
      window.Carousel3D.setMorph(1);
      document.body.classList.remove("is-loading");
      onComplete();
      return;
    }

    window.Carousel3D.setLoadProgress(0.02);
    window.Carousel3D.setMorph(0);
    setOdometer(0);

    let finished = false;
    const counter = { val: 0 };
    const morphProxy = { t: 0 };

    const finishReveal = () => {
      if (finished) return;
      finished = true;
      setOdometer(100);
      window.Carousel3D.setLoadProgress(1);

      const tl = gsap.timeline({
        onComplete: () => {
          preBg.style.display = "none";
          preUi.style.display = "none";
          if (mobileCtrl) mobileCtrl.classList.add("is-ready");
          document.body.classList.remove("is-loading");
          onComplete();
        }
      });

      // Stage 1 (t=0..0.55s): White backdrop dissolves FIRST so golden clouds appear behind the closed tilted 3D circle
      tl.to(preBg, {
        opacity: 0,
        duration: 0.65,
        ease: "power2.inOut"
      }, 0.1);

      tl.to(preUi, {
        opacity: 0,
        duration: 0.55,
        ease: "power2.in"
      }, 0.22);

      // Stage 2 (t=0.35..1.55s): Closed 3D circle unfolds smoothly into panoramic sky gallery
      tl.to(morphProxy, {
        t: 1,
        duration: 1.2,
        ease: "power3.inOut",
        onUpdate: () => window.Carousel3D.setMorph(morphProxy.t)
      }, 0.35);

      tl.add(() => {
        if (mainNav) mainNav.classList.add("is-visible");
      }, 0.72);

      tl.fromTo(
        ref1Bottom,
        { opacity: 0, y: 18 },
        { opacity: 1, y: 0, duration: 0.75, ease: "power3.out" },
        0.82
      );
    };

    // Counter reaches 100% smoothly while the 18 cards sequentially assemble into the full 360° tilted ring
    const countTween = gsap.to(counter, {
      val: 100,
      duration: 2.2,
      ease: "power1.inOut",
      onUpdate: () => {
        setOdometer(counter.val);
        window.Carousel3D.setLoadProgress(counter.val / 100);
      },
      onComplete: finishReveal
    });

    if (skipBtn) {
      skipBtn.addEventListener("click", () => {
        countTween.kill();
        finishReveal();
      });
    }
  }

  function initSmoothScroll() {
    if (reducedMotion || typeof window.Lenis !== "function") return;
    lenis = new window.Lenis({
      duration: 1.15,
      easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
      smoothWheel: true,
      touchMultiplier: 1.4
    });

    if (window.ScrollTrigger) {
      lenis.on("scroll", window.ScrollTrigger.update);
      gsap.ticker.add((time) => {
        if (!scrollPaused) lenis.raf(time * 1000);
      });
      gsap.ticker.lagSmoothing(0);
    } else {
      function raf(time) {
        if (!scrollPaused) lenis.raf(time);
        requestAnimationFrame(raf);
      }
      requestAnimationFrame(raf);
    }
  }

  function initScrollChoreography() {
    if (reducedMotion || !window.gsap || !window.ScrollTrigger) return;
    gsap.registerPlugin(window.ScrollTrigger);

    const stage = document.getElementById("hero-transition-stage");
    const curtain = document.getElementById("ref2-reveal-curtain");
    const skyImg = document.getElementById("ref1-sky-img");
    const ref1Bottom = document.getElementById("ref1-bottom-bar");
    const ref1Cue = document.querySelector(".ref1-scroll-cue");
    const mobileCtrl = document.getElementById("ref1-mobile-controls");
    const heroWatermark = document.getElementById("hero-watermark");
    const portraitWrap = document.getElementById("ref2-portrait-wrap");
    const mainNav = document.getElementById("ref2-nav");

    window.ScrollTrigger.config({ ignoreMobileResize: true });
    gsap.set(curtain, { yPercent: 100, opacity: 1 });

    const morphTl = gsap.timeline({
      scrollTrigger: {
        trigger: stage,
        start: "top top",
        end: "+=145%",
        pin: true,
        scrub: 0.9,
        anticipatePin: 1,
        invalidateOnRefresh: true,
        onUpdate: (self) => {
          const p = self.progress;
          window.Carousel3D.setScrollExit(Math.min(1, p * 1.4));
          if (mainNav) {
            mainNav.classList.add("is-visible");
            mainNav.classList.toggle("is-editorial", p > 0.45);
          }
          if (mobileCtrl) {
            mobileCtrl.style.opacity = String(Math.max(0, 1 - p * 3));
          }
        }
      }
    });

    morphTl
      .fromTo(skyImg, { scale: 1.08, yPercent: 0 }, { scale: 1.22, yPercent: -5, ease: "none" }, 0)
      .to([ref1Bottom, ref1Cue], { opacity: 0, y: -24, ease: "power1.in" }, 0)
      .fromTo(curtain, { yPercent: 100 }, { yPercent: 0, ease: "power2.inOut" }, 0.16)
      .fromTo(heroWatermark, { xPercent: 12 }, { xPercent: -16, ease: "none" }, 0.2)
      .fromTo(portraitWrap, { y: 24, scale: 0.96, opacity: 1 }, { y: 0, scale: 1, opacity: 1, ease: "power2.out" }, 0.24);

    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (window.ScrollTrigger) window.ScrollTrigger.refresh();
      }, 180);
    });

    document.querySelectorAll(".watermark-scroller").forEach((el) => {
      const dir = Number(el.getAttribute("data-watermark-speed") || -1);
      gsap.fromTo(
        el,
        { xPercent: dir > 0 ? -18 : 6 },
        {
          xPercent: dir > 0 ? 6 : -22,
          ease: "none",
          scrollTrigger: {
            trigger: el.parentElement,
            start: "top bottom",
            end: "bottom top",
            scrub: 0.8
          }
        }
      );
    });

    document.querySelectorAll(".stagger-lines").forEach((el) => {
      gsap.fromTo(
        el,
        { y: 38, opacity: 0 },
        {
          y: 0,
          opacity: 1,
          duration: 0.85,
          ease: "power3.out",
          scrollTrigger: {
            trigger: el,
            start: "top 86%",
            end: "top 40%",
            toggleActions: "play reverse play reverse"
          }
        }
      );
    });

    document.querySelectorAll(".ref2-panel-card").forEach((panel) => {
      gsap.fromTo(
        panel,
        { y: 44, scale: 0.965, opacity: 0.86 },
        {
          y: 0,
          scale: 1,
          opacity: 1,
          ease: "power2.out",
          scrollTrigger: {
            trigger: panel,
            start: "top 90%",
            end: "top 38%",
            scrub: 0.75
          }
        }
      );
    });

    document.querySelectorAll(".collage-tile").forEach((tile, idx) => {
      gsap.fromTo(
        tile,
        { y: idx % 2 === 0 ? 28 : 46, opacity: 0.3 },
        {
          y: 0,
          opacity: 1,
          ease: "power2.out",
          scrollTrigger: {
            trigger: tile,
            start: "top 92%",
            end: "top 55%",
            scrub: 0.65
          }
        }
      );
    });
  }

  function scrollToTarget(selectorOrTop) {
    if (selectorOrTop === "top") {
      if (lenis) lenis.scrollTo(0, { duration: 1.2 });
      else window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const target = document.querySelector(selectorOrTop);
    if (!target) return;
    if (lenis) {
      lenis.scrollTo(target, { offset: -54, duration: 1.2 });
    } else {
      target.scrollIntoView({ behavior: "smooth" });
    }
  }

  function pauseScroll(flag) {
    scrollPaused = flag;
    if (!flag) {
      if (particlesWake) particlesWake();
      if (cursorWake) cursorWake();
    }
    if (!lenis) return;
    if (flag) lenis.stop();
    else lenis.start();
  }

  function refreshTriggers() {
    if (window.ScrollTrigger) {
      window.ScrollTrigger.refresh();
    }
  }

  function cleanup() {
    while (cleanupCallbacks.length) {
      const fn = cleanupCallbacks.pop();
      try {
        fn();
      } catch (_) {}
    }
  }

  return {
    init,
    scrollToTarget,
    pauseScroll,
    refreshTriggers,
    cleanup
  };
})();
