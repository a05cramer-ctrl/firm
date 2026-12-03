
// ---- reveal on scroll ----
(function(){var els=document.querySelectorAll('.rv');if(!('IntersectionObserver'in window)){els.forEach(function(e){e.classList.add('on')});return}
var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('on');io.unobserve(e.target)}})},{rootMargin:'0px 0px -8% 0px'});els.forEach(function(e){io.observe(e)})})();

// ---- intro: one deterministic frame(t), 2.4 s, 3 beats ----
// 1) a jagged market line squeezes in from both sides  2) two bars close on it and cannot close; it holds dead level and turns green
// 3) the bars part like glass doors, revealing the page, and the line slides back into the F's arm. The last frame is the hero.
(function(){
  var d=document.documentElement;if(!d.classList.contains('intro-on'))return;
  try{sessionStorage.setItem('firm_intro','1')}catch(e){}
  var box=document.getElementById('intro'),cv=document.getElementById('intro-canvas'),ctx=cv.getContext('2d'),img=document.getElementById('f-img');
  var T=2.4,done=false,start=0,raf=0;
  function bz(p1x,p1y,p2x,p2y){return function(x){if(x<=0)return 0;if(x>=1)return 1;var t=x;for(var i=0;i<8;i++){var cx=3*p1x*t*(1-t)*(1-t)+3*p2x*t*t*(1-t)+t*t*t-x;var dx=3*p1x*(1-t)*(1-t)+6*(p2x-p1x)*t*(1-t)+3*(1-p2x)*t*t;if(Math.abs(cx)<1e-5)break;t-=cx/(dx||1e-6);t=Math.min(1,Math.max(0,t))}return 3*p1y*t*(1-t)*(1-t)+3*p2y*t*t*(1-t)+t*t*t}}
  var E=bz(.16,1,.3,1);
  function cl(x){return x<0?0:x>1?1:x}
  function h(i){var s=Math.sin(i*127.1+311.7)*43758.5453;return s-Math.floor(s)}
  function jag(u,seed){var i=Math.floor(u),f=u-i;return (h(i+seed)*2-1)*(1-f)+(h(i+1+seed)*2-1)*f}
  function bps(){var c=window.FIRM_CFG||{},b=Math.round(Number(c.SLIPPAGE_BPS)||100);return Math.min(300,Math.max(50,b))}
  function geom(){var W=innerWidth,H=innerHeight,r=img.getBoundingClientRect();
    return{W:W,H:H,tipX:r.left+r.width*.8227,y:Math.round(r.top+r.height*.4947)+.5,band:(6+bps()*.12)*(W<640?.8:1)}}
  function greenLine(x0,x1,y,a){ctx.lineCap='round';[[14,.05],[7,.12],[3,.35]].forEach(function(s){ctx.strokeStyle='rgba(43,227,122,'+(s[1]*a)+')';ctx.lineWidth=s[0];ctx.beginPath();ctx.moveTo(x0,y);ctx.lineTo(x1,y);ctx.stroke()});
    ctx.strokeStyle='rgba(43,227,122,'+a+')';ctx.lineWidth=1.6;ctx.beginPath();ctx.moveTo(x0,y);ctx.lineTo(x1,y);ctx.stroke()}
  function glassEdge(y,W,a,up){var g=ctx.createLinearGradient(0,0,W,0);g.addColorStop(0,'rgba(255,255,255,'+(.25*a)+')');g.addColorStop(.5,'rgba(255,255,255,'+(.9*a)+')');g.addColorStop(1,'rgba(255,255,255,'+(.25*a)+')');
    var s=ctx.createLinearGradient(0,y,0,y+(up?-26:26));s.addColorStop(0,'rgba(255,255,255,'+(.07*a)+')');s.addColorStop(1,'rgba(255,255,255,0)');ctx.fillStyle=s;ctx.fillRect(0,up?y-26:y,W,26);
    ctx.fillStyle=g;ctx.fillRect(0,y-.75,W,1.5)}
  function frame(t){
    var G=geom(),W=G.W,H=G.H,y=G.y,dpr=Math.min(2,devicePixelRatio||1);
    if(cv.width!==Math.round(W*dpr)||cv.height!==Math.round(H*dpr)){cv.width=Math.round(W*dpr);cv.height=Math.round(H*dpr)}
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,W,H);
    var amp=Math.min(110,H*.12),mid=W/2;
    if(t<1.4){
      ctx.fillStyle='#08080A';ctx.fillRect(0,0,W,H);
      var p=E(cl(t/.7)),q=E(cl((t-.7)/.7));
      // the market: two jagged halves squeezing in, flattening as the bars close
      var a=amp*(1-q),xl=-mid+p*mid*2,xr=W+mid-p*mid*2; // halves travel in from the edges
      ctx.lineJoin='round';ctx.lineWidth=1.4;ctx.strokeStyle='rgba(255,255,255,'+(.62*(1-q)+.08)+')';
      ctx.beginPath();for(var x=Math.max(0,xl-mid);x<=Math.min(xl,mid)+.1;x+=7){var u=(x-xl)/7,k=cl((xl-x)/40);ctx.lineTo(x,y+jag(u,3)*a*k)}ctx.stroke();
      ctx.beginPath();for(var x2=Math.max(mid,xr);x2<=Math.min(W,xr+mid)+.1;x2+=7){var u2=(x2-xr)/7,k2=cl((x2-xr)/40);ctx.lineTo(x2,y+jag(u2,17)*a*k2)}ctx.stroke();
      // as it settles, it turns into your price
      if(q>0)greenLine(0,W,y,q);
      // two bars try to close on it (the sandwich) and stop at your slippage
      if(t>=.7){var gap=G.band+(H*.55)*(1-q),ba=cl(q*3);glassEdge(y-gap,W,ba,true);glassEdge(y+gap,W,ba,false)}
    }else{
      var r=E(cl((t-1.4)/1.0)),top=(y-G.band)*(1-r),bot=(y+G.band)+(H-y-G.band)*r;
      ctx.fillStyle='#08080A';ctx.fillRect(0,0,W,Math.max(0,top));ctx.fillRect(0,bot,W,Math.max(0,H-bot));
      glassEdge(top,W,1-r*.6,true);glassEdge(bot,W,1-r*.6,false);
      // the part of the line left of the F tip slides back into the arm
      var x0=G.tipX*r;if(G.tipX-x0>1)greenLine(x0,G.tipX,y,1);
    }
  }
  function end(){if(done)return;done=true;cancelAnimationFrame(raf);d.classList.remove('intro-on');box.remove();
    ['click','keydown','wheel','touchstart','scroll'].forEach(function(e){removeEventListener(e,skip,true)})}
  function skip(e){if(e&&e.type==='keydown'&&e.key==='Tab')return;end()}
  function loop(now){if(done)return;if(!start)start=now;var t=(now-start)/1000;if(t>=T){frame(T);end();return}frame(t);raf=requestAnimationFrame(loop)}
  ['click','keydown','wheel','touchstart','scroll'].forEach(function(e){addEventListener(e,skip,{capture:true,passive:true})});
  document.getElementById('intro-skip').onclick=end;
  frame(0);box.classList.add('drawn');raf=requestAnimationFrame(loop);setTimeout(end,3000);
})();
