
// Intro plays once per session, never with reduced motion. Decide before first paint so the hero never flashes.
(function(){try{var d=document.documentElement;if(!matchMedia('(prefers-reduced-motion: reduce)').matches&&!sessionStorage.getItem('firm_intro')&&scrollY<40)d.classList.add('intro-on');}catch(e){}})();
