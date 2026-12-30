// The pages around the signing tool. Each is a <section data-page> in index.html, shown
// for its address (#pricing). They share one document, so an open PDF and its ink stay
// put while someone reads another page.

const HOME = 'home';
const DOCUMENT = 'document';

/** hasDocument() tells whether a PDF is open; without one, its page falls back to Home. */
export function setUpSite({ hasDocument }) {
  const pages = [...document.querySelectorAll('[data-page]')];
  const links = document.querySelectorAll('.site-header a, .site-footer a');
  let current = null;

  function show() {
    const wanted = location.hash.slice(1);
    const known = pages.some((page) => page.dataset.page === wanted) && (wanted !== DOCUMENT || hasDocument());
    const name = known ? wanted : HOME;

    for (const link of document.querySelectorAll('.needs-document')) link.hidden = !hasDocument();
    if (name === current) return;
    current = name;

    for (const page of pages) page.hidden = page.dataset.page !== name;
    const { title } = pages.find((page) => page.dataset.page === name).dataset;
    document.title = title ? `${title} · Ink Signature` : 'Ink Signature';
    document.body.classList.toggle('signing', name === DOCUMENT);
    for (const link of links) {
      if (link.hash === `#${name}`) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    scrollTo(0, 0);
  }

  addEventListener('hashchange', show);
  setUpHelp();
  show();

  return {
    /** Shows the open PDF right away, so its size on screen can be measured. */
    showDocument() {
      if (location.hash !== `#${DOCUMENT}`) history.pushState(null, '', `#${DOCUMENT}`);
      show();
    },
  };
}

function setUpHelp() {
  const search = document.getElementById('help-search');
  const topics = [...document.querySelectorAll('[data-topic]')];
  const buttons = [...document.querySelectorAll('#help-topics button')];
  let topic = topics[0].dataset.topic;

  const words = (text) => text.toLowerCase().split(/[^a-z0-9$.]+/).filter(Boolean);

  function show() {
    const wanted = words(search.value);
    let found = 0;
    for (const section of topics) {
      let matches = 0;
      for (const question of section.querySelectorAll('details')) {
        const text = `${section.dataset.topic} ${question.textContent}`.toLowerCase();
        question.hidden = !wanted.every((word) => text.includes(word));
        if (!question.hidden) matches++;
      }
      // Searching looks through every topic; otherwise only the chosen one shows.
      section.hidden = wanted.length ? !matches : section.dataset.topic !== topic;
      found += matches;
    }
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(!wanted.length && button.value === topic));
    }
    document.getElementById('help-none').hidden = found > 0;
  }

  search.addEventListener('input', show);
  for (const button of buttons) {
    button.addEventListener('click', () => {
      topic = button.value;
      search.value = '';
      show();
    });
  }
  show();
}
