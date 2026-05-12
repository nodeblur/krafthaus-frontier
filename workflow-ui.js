(function initKrafthausWorkflowUi(global) {
  function initReveal() {
    const reveals = document.querySelectorAll("[data-reveal]");
    if (!reveals.length) return;
    if (window.matchMedia && window.matchMedia("(max-width: 760px)").matches) {
      reveals.forEach((el) => el.classList.add("is-visible"));
      return;
    }
    if (!("IntersectionObserver" in window)) {
      reveals.forEach((el) => el.classList.add("is-visible"));
      return;
    }

    const observer = new IntersectionObserver(
      (entries, obs) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            obs.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.08, rootMargin: "0px 0px -8% 0px" }
    );

    reveals.forEach((el) => observer.observe(el));
  }

  function initWorkflowProgress() {
    const section = document.getElementById("workflow");
    const progressFill = document.getElementById("workflow-progress-fill");
    const progressLabel = document.getElementById("workflow-progress-label");
    if (!section || !progressFill || !progressLabel) return;

    const steps = Array.from(section.querySelectorAll(".flow-step[data-step]"));
    if (!steps.length) return;

    let activeIndex = 0;
    let rafId = null;
    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

    const setActive = (index) => {
      const safeIndex = Math.max(0, Math.min(index, steps.length - 1));
      if (safeIndex === activeIndex && progressLabel.textContent) return;
      activeIndex = safeIndex;

      steps.forEach((stepEl, idx) => {
        stepEl.classList.toggle("is-active", idx === safeIndex);
      });

      const step = steps[safeIndex];
      const stepNumber = Number(step.dataset.step || safeIndex + 1);
      const stepLabel = step.dataset.stepLabel || step.querySelector("h4")?.textContent || `Step ${stepNumber}`;
      const pct = Math.round((stepNumber / steps.length) * 100);

      progressFill.style.width = `${pct}%`;
      progressLabel.textContent = `Step ${stepNumber} of ${steps.length}: ${stepLabel}`;
    };

    setActive(0);

    const updateFromScroll = () => {
      rafId = null;
      const rect = section.getBoundingClientRect();
      const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 800;
      const startLine = viewportHeight * 0.72;
      const endLine = -Math.max(220, rect.height * 0.2);
      const denominator = Math.max(1, startLine - endLine);
      const progress = clamp((startLine - rect.top) / denominator, 0, 1);
      const stepIndex = clamp(Math.floor(progress * steps.length), 0, steps.length - 1);
      setActive(stepIndex);
    };

    const scheduleUpdate = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(updateFromScroll);
    };

    updateFromScroll();
    window.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate);
  }

  global.KrafthausWorkflowUi = {
    initReveal,
    initWorkflowProgress,
  };
})(window);
