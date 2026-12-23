(() => {
  const toggle = document.getElementById("themeToggle");

  function applyTheme(theme) {
    document.body.dataset.theme = theme;
    if (!toggle) return;

    const isDark = theme === "dark";
    toggle.innerHTML = `<i class="fas fa-${isDark ? "sun" : "moon"}" aria-hidden="true"></i>`;
    const label = `Switch to ${isDark ? "light" : "dark"} mode`;
    toggle.setAttribute("aria-label", label);
    toggle.title = label;
  }

  applyTheme(localStorage.getItem("videohub_theme") || "light");
  toggle?.addEventListener("click", () => {
    const nextTheme = document.body.dataset.theme === "dark" ? "light" : "dark";
    localStorage.setItem("videohub_theme", nextTheme);
    applyTheme(nextTheme);
  });
})();
