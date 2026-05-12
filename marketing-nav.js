(function initKrafthausMarketingNav(global) {
  function asString(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  function normalizePathname(pathname) {
    const path = asString(pathname) || "/";
    if (path === "/") return "/";
    return path.endsWith("/") ? path.slice(0, -1) || "/" : path;
  }

  function buildPathToIdMap(sectionRouteMap) {
    return Object.fromEntries(
      Object.entries(sectionRouteMap || {}).map(([sectionId, pathname]) => [normalizePathname(pathname), sectionId])
    );
  }

  function sectionIdFromPathname(pathname, pathToIdMap) {
    return pathToIdMap[normalizePathname(pathname)] || "";
  }

  function sectionIdFromHref(href, pathToIdMap) {
    const raw = asString(href);
    if (!raw) return "";
    if (raw.startsWith("#")) return raw.slice(1);

    try {
      const url = new URL(raw, window.location.origin);
      if (url.origin !== window.location.origin) return "";
      return sectionIdFromPathname(url.pathname, pathToIdMap);
    } catch {
      return "";
    }
  }

  function scrollToSection(sectionId, behavior) {
    const section = document.getElementById(sectionId);
    if (!section) return false;
    section.scrollIntoView({ behavior: behavior || "smooth", block: "start" });
    return true;
  }

  function resolveRouteView(pathname, pathToIdMap) {
    const normalizedPath = normalizePathname(pathname || window.location.pathname);
    if (normalizedPath === "/") return "home";
    const sectionId = sectionIdFromPathname(normalizedPath, pathToIdMap);
    return sectionId || "home";
  }

  function applyRouteViewClass(pathname, pathToIdMap) {
    if (!document.body) return;
    const nextClass = `route-view-${resolveRouteView(pathname, pathToIdMap)}`;
    Array.from(document.body.classList).forEach((name) => {
      if (name.startsWith("route-view-")) {
        document.body.classList.remove(name);
      }
    });
    document.body.classList.add(nextClass);
  }

  function isSectionVisible(sectionId) {
    const section = document.getElementById(sectionId);
    if (!section) return false;
    const style = window.getComputedStyle(section);
    return style.display !== "none" && style.visibility !== "hidden";
  }

  function scrollToSectionWhenVisible(sectionId, behavior, attemptsRemaining = 4) {
    if (isSectionVisible(sectionId)) {
      return scrollToSection(sectionId, behavior);
    }
    if (attemptsRemaining <= 0) {
      return scrollToSection(sectionId, behavior);
    }
    window.requestAnimationFrame(() => {
      scrollToSectionWhenVisible(sectionId, behavior, attemptsRemaining - 1);
    });
    return false;
  }

  function isMarketingPage() {
    return document.body.classList.contains("page-marketing");
  }

  function emitRouteChange(pathname, sectionId) {
    const detail = {
      pathname: normalizePathname(pathname || window.location.pathname),
      sectionId: asString(sectionId),
    };
    window.dispatchEvent(new CustomEvent("krafthaus:routechange", { detail }));
  }

  function initSectionRoutes(options = {}) {
    if (!isMarketingPage()) return;

    const sectionRouteMap = options.sectionRouteMap || {};
    const pathToIdMap = buildPathToIdMap(sectionRouteMap);
    applyRouteViewClass(window.location.pathname, pathToIdMap);

    const routeLinks = Array.from(document.querySelectorAll("a[href]"))
      .map((link) => {
        const sectionId = sectionIdFromHref(link.getAttribute("href"), pathToIdMap);
        if (!sectionId || !document.getElementById(sectionId)) return null;
        return { link, sectionId };
      })
      .filter(Boolean);

    routeLinks.forEach(({ link, sectionId }) => {
      link.addEventListener("click", (event) => {
        if (event.defaultPrevented || event.button !== 0) return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

        const targetPath = sectionRouteMap[sectionId] || "/";
        const currentPath = normalizePathname(window.location.pathname);
        const shouldOpenDecisionModal =
          sectionId === "decision-run" && link.hasAttribute("data-decision-modal-trigger") && currentPath !== targetPath;

        if (shouldOpenDecisionModal) {
          event.preventDefault();
          window.dispatchEvent(
            new CustomEvent("krafthaus:open-intake-modal", {
              detail: {
                source: asString(link.dataset.trackId) || "decision_modal_link",
                prefill: {
                  decisionType: asString(link.dataset.packCta),
                  kpiBriefCount: asString(link.dataset.packKpiCount),
                  optionReadiness: asString(link.dataset.packOptionReadiness),
                  targetDate: asString(link.dataset.packTargetDate),
                  notes: asString(link.dataset.packQuestion),
                  source: "decision_modal",
                },
              },
            })
          );
          return;
        }

        event.preventDefault();

        if (currentPath !== targetPath) {
          window.history.pushState({ sectionId }, "", targetPath);
          applyRouteViewClass(targetPath, pathToIdMap);
          emitRouteChange(targetPath, sectionId);
          scrollToSectionWhenVisible(sectionId, "smooth");
          return;
        }

        scrollToSection(sectionId, "smooth");
        emitRouteChange(targetPath, sectionId);
      });
    });

    const initialSectionId =
      sectionIdFromPathname(window.location.pathname, pathToIdMap) || asString(window.location.hash).replace(/^#/, "");
    if (initialSectionId && document.getElementById(initialSectionId)) {
      window.requestAnimationFrame(() => {
        scrollToSection(initialSectionId, "auto");
      });
    }

    window.addEventListener("popstate", () => {
      applyRouteViewClass(window.location.pathname, pathToIdMap);
      const sectionId = sectionIdFromPathname(window.location.pathname, pathToIdMap);
      if (sectionId && document.getElementById(sectionId)) {
        scrollToSection(sectionId, "auto");
        emitRouteChange(window.location.pathname, sectionId);
        return;
      }
      if (normalizePathname(window.location.pathname) === "/") {
        window.scrollTo({ top: 0, behavior: "auto" });
        emitRouteChange("/", "");
      }
    });
  }

  function initNavSectionState(options = {}) {
    const sectionRouteMap = options.sectionRouteMap || {};
    const pathToIdMap = buildPathToIdMap(sectionRouteMap);

    const links = Array.from(
      document.querySelectorAll(".nav-links a[href]:not([data-auth-nav-link='true']), .mobile-subnav a[href]:not([data-auth-nav-link='true'])")
    );
    if (!links.length) return;

    const targets = links
      .map((link) => {
        const href = asString(link.getAttribute("href"));
        const id = sectionIdFromHref(href, pathToIdMap);
        const section = id ? document.getElementById(id) : null;
        if (!id || !section) return null;
        return { id, link, section };
      })
      .filter(Boolean);

    if (!targets.length) return;

    const setActive = (activeId) => {
      targets.forEach(({ id, link }) => {
        const isActive = id === activeId;
        link.classList.toggle("is-active", isActive);
        if (isActive) {
          link.setAttribute("aria-current", "page");
        } else {
          link.removeAttribute("aria-current");
        }
      });
    };

    targets.forEach(({ id, link }) => {
      link.addEventListener("click", () => {
        if (normalizePathname(sectionRouteMap[id] || "") === "/pricing") {
          setActive("");
          return;
        }
        setActive(id);
      });
    });

    const syncActiveFromRoute = (pathname, hash = window.location.hash) => {
      const normalizedPath = normalizePathname(pathname || window.location.pathname);
      const hashId = asString(hash).replace(/^#/, "");
      const pathId = sectionIdFromPathname(normalizedPath, pathToIdMap);

      if ((normalizedPath === "/" || normalizedPath === "/pricing") && !hashId) {
        setActive("");
        return;
      }

      if (pathId && targets.some((item) => item.id === pathId)) {
        setActive(pathId);
        return;
      }

      if (hashId && targets.some((item) => item.id === hashId)) {
        setActive(hashId);
        return;
      }

      setActive("");
    };

    syncActiveFromRoute(window.location.pathname, window.location.hash);
    window.addEventListener("krafthaus:routechange", (event) => {
      const pathname = event && event.detail ? event.detail.pathname : window.location.pathname;
      syncActiveFromRoute(pathname, window.location.hash);
    });
    window.addEventListener("hashchange", () => {
      syncActiveFromRoute(window.location.pathname, window.location.hash);
    });
  }

  global.KrafthausMarketingNav = {
    initSectionRoutes,
    initNavSectionState,
  };
})(window);
