(() => {
  const cookieName = 'uv_age_confirmed';
  const gate = document.getElementById('ageGate');
  const enter = document.getElementById('ageGateEnter');
  const error = document.getElementById('ageGateError');
  if (!gate || !enter) return;

  const hasConfirmation = () => document.cookie.split(';').some((item) => item.trim().startsWith(`${cookieName}=`));
  const setGateState = () => {
    gate.hidden = hasConfirmation();
    document.body.classList.toggle('age-gate-open', !gate.hidden);
    if (!gate.hidden) enter.focus();
  };

  setGateState();
  enter.addEventListener('click', () => {
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${cookieName}=1; Max-Age=86400; Path=/; SameSite=Lax${secure}`;
    if (hasConfirmation()) setGateState();
    else if (error) error.hidden = false;
  });
})();
