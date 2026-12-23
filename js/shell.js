(() => {
  const sidebar = document.getElementById("sidebar");
  const main = document.querySelector(".main");
  const toggle = document.getElementById("menuToggle");
  if (!sidebar || !main || !toggle) return;

  const mobile = () => window.innerWidth <= 800;
  const setExpanded = (expanded) => {
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.setAttribute("aria-label", expanded ? "Hide sidebar" : "Show sidebar");
  };

  if (mobile()) setExpanded(false);

  toggle.addEventListener("click", () => {
    if (mobile()) {
      const expanded = sidebar.classList.toggle("open");
      setExpanded(expanded);
    } else {
      const hidden = sidebar.classList.toggle("hidden");
      main.classList.toggle("sidebar-hidden", hidden);
      setExpanded(!hidden);
    }
  });
})();
