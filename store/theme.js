// Picks the look of a store page from ?product= (checkout) or ?app= (activate, re-download, manage).
// Runs in the head, before the page paints, so there is no flash of the wrong theme. Unknown or missing = iGroup.
(function () {
  var q = new URLSearchParams(location.search);
  var p = q.get('product') || q.get('app') || 'igroup';
  var themes = { igroup: '/igroup/assets/igroup.css?v=2', pigeon: '/pigeon/assets/pigeon.css?v=5' };
  if (!themes[p]) p = 'igroup';
  document.write('<link rel="stylesheet" href="' + themes[p] + '">');
  document.documentElement.classList.add(p);
})();
