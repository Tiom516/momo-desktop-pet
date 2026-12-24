(function () {
  var root = document.documentElement;
  var electron = !!(window.petAPI && window.petAPI.isElectron);
  root.classList.toggle('electron', electron);
  root.classList.toggle('browser', !electron);
  if (window.self !== window.top) root.classList.add('embedded');
  try {
    root.classList.toggle('standalone', !electron && window.self === window.top);
  } catch (e) { /* ignore */ }
})();
