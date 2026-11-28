'use strict'
document.getElementById('retry').addEventListener('click', () => window.bidexactDesktop.retry())
window.bidexactDesktop.portal().then((origin) => { document.getElementById('where').textContent = origin })
