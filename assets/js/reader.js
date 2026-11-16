(() => {
  'use strict';
  const manifest=window.BUFF_MEDIA?.readers || {},cache=new Map(),queue=[],active=new Set();
  let generation=0,cleanup=()=>{};
  const el=(tag,className,text)=>{const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=text;return node;};
  const safe=path=>/^assets\/(?:readers|experiences|uploads)\/[a-z0-9-]+\.webp$/.test(path || '');
  const assetURL=path=>window.BUFF_ASSET_URL?.(path)??path;
  const canPrefetch=()=>!navigator.connection?.saveData&&!/^(slow-)?2g$/.test(navigator.connection?.effectiveType || '');
  function pump(){
    queue.sort((a,b)=>a.priority-b.priority);
    while(active.size<2&&queue.length){
      const job=queue.shift();
      if(job.generation!==null&&job.generation!==generation){cache.delete(job.src);job.resolve(null);continue;}
      active.add(job);const image=new Image();image.decoding='async';image.fetchPriority=job.priority<=0?'high':'low';
      let settled=false;
      const finish=(error)=>{
        if(settled)return;settled=true;clearTimeout(timer);image.onload=image.onerror=null;active.delete(job);
        if(error){image.src=assetURL('');cache.delete(job.src);job.reject(error);}else{job.done=true;job.resolve(job.src);}
        pump();
      };
      const timer=setTimeout(()=>finish(new Error('Image timeout')),22000);
      job.cancel=()=>{const error=new Error('Reader request cancelled');error.name='AbortError';finish(error);};
      image.onload=async()=>{try{await image.decode();}catch{}finish();};
      image.onerror=()=>finish(new Error('Image unavailable'));image.src=assetURL(job.src);
    }
  }
  function load(src,priority=0,token=generation){
    if(!safe(src))return Promise.reject(new Error('Invalid reader image'));
    const existing=cache.get(src);
    if(existing){existing.priority=Math.min(existing.priority,priority);return existing.promise;}
    const job={src,priority,generation:token,done:false};
    job.promise=new Promise((resolve,reject)=>{job.resolve=resolve;job.reject=reject;});cache.set(src,job);queue.push(job);
    if(cache.size>48){for(const [key,value]of cache){if(value.done){cache.delete(key);break;}}}
    pump();return job.promise;
  }
  function reset(){
    generation++;cleanup();cleanup=()=>{};
    for(const job of [...active])if(job.generation!==null&&job.generation!==generation)job.cancel();
    pump();
  }
  function prefetch(url){
    const first=manifest[url]?.pages[0];if(first&&canPrefetch())load(first.preview,5,null).catch(()=>{});
  }
  function mount(viewer,info,download,controls){
    const data=manifest[info.url],token=generation;
    if(!data?.pages?.length)return;
    viewer.classList.add('experience-reader');
    const toolbar=el('div','reader-toolbar'),label=el('label','','页码 '),select=el('select');select.setAttribute('aria-label','选择阅读页码');
    data.pages.forEach((page,index)=>{const option=el('option','',`${index+1} / ${data.pages.length}`);option.value=index;select.append(option);});label.append(select);
    const zoom=el('button','reader-zoom','高清阅读');zoom.type='button';zoom.setAttribute('aria-pressed','false');
    toolbar.append(label,zoom);
    if(download){
      download.textContent='下载 PDF ↓';
      toolbar.append(download);
    }
    const list=el('div','experience-pages'),figures=[],states=[];let zoomed=false,current=0,scheduled=false;
    function prioritize(index){
      const keep=new Set();
      data.pages.slice(Math.max(0,index-1),index+2).forEach(page=>keep.add(page.preview));
      if(zoomed)keep.add(data.pages[index].full);
      for(let i=queue.length-1;i>=0;i--){const job=queue[i];if(job.generation!==null&&!keep.has(job.src)){queue.splice(i,1);cache.delete(job.src);job.resolve(null);}}
      for(const job of [...active])if(job.generation!==null&&!keep.has(job.src))job.cancel();
    }
    function ensure(index,quality=1,priority=0){
      const state=states[index];if(!state||state.shown>=quality||state.requested.has(quality))return;
      if(quality===1&&state.requested.has(2))return;
      const source=quality===2?state.page.full:state.page.preview;state.requested.add(quality);
      state.retry.hidden=true;
      state.figure.setAttribute('aria-busy','true');
      if(!state.shown||quality===2&&index===current){state.status.textContent=quality===2?'正在加载高清页面…':'正在加载清晰页面…';state.status.hidden=false;}
      // Let the browser load the displayed preview itself. Scrolling must not
      // repeatedly cancel a visible image while a separate decoder is working.
      if(quality===1){
        clearTimeout(state.timer);
        state.image.loading=index===current?'eager':'lazy';
        state.image.fetchPriority=index===current?'high':'low';
        state.image.onload=()=>{if(token!==generation)return;clearTimeout(state.timer);state.shown=Math.max(state.shown,1);state.figure.setAttribute('aria-busy','false');state.status.hidden=true;state.retry.hidden=true;};
        state.image.onerror=()=>{if(token!==generation)return;clearTimeout(state.timer);state.requested.delete(1);state.figure.setAttribute('aria-busy','false');state.status.hidden=true;state.retry.hidden=false;};
        state.timer=setTimeout(()=>{if(!state.shown&&token===generation){state.status.hidden=true;state.retry.hidden=false;}},20000);
        state.image.src=assetURL(source);
        return;
      }
      load(source,priority,token).then(src=>{
        if(!src){state.requested.delete(quality);state.status.textContent='清晰页待加载';state.figure.setAttribute('aria-busy','false');return;}
        if(token!==generation||quality<state.shown)return;
        state.image.src=assetURL(src);state.shown=quality;state.figure.setAttribute('aria-busy','false');state.retry.hidden=true;
        state.status.hidden=!(zoomed&&index===current&&quality<2);
      }).catch(error=>{
        state.requested.delete(quality);if(token!==generation)return;
        if(error.name==='AbortError'){state.status.textContent='清晰页待加载';state.figure.setAttribute('aria-busy','false');return;}
        state.status.hidden=true;state.retry.hidden=false;
        state.retry.textContent=state.shown?'高清暂未加载，点击重试':'此页暂未加载，点击重试';
      });
    }
    function update(){
      scheduled=false;if(token!==generation||viewer.hidden)return;
      const anchor=(controls||toolbar).getBoundingClientRect().bottom+20;
      let index=figures.findIndex(figure=>figure.getBoundingClientRect().bottom>anchor);
      if(index<0)index=figures.length-1;current=index;select.value=String(index);
      prioritize(index);
      ensure(index,zoomed?2:1,0);if(canPrefetch())ensure(index+1,1,3);
    }
    data.pages.forEach((page,index)=>{
      const figure=el('figure','experience-page');figure.setAttribute('aria-busy','true');
      figure.style.setProperty('--reader-page-ratio', String(page.width/page.height));
      const image=el('img');image.width=page.width;image.height=page.height;image.decoding='async';image.style.aspectRatio=page.width+'/'+page.height;image.alt=`${info.title} · 第 ${index+1} 页`;
      if(/^data:image\/webp;base64,[A-Za-z0-9+/=]+$/.test(page.placeholder || ''))image.src=assetURL(page.placeholder);
      const status=el('span','reader-page-status','清晰页待加载'),retry=el('button','reader-page-retry','此页暂未加载，点击重试');retry.type='button';retry.hidden=true;
      retry.addEventListener('click',()=>{const quality=zoomed&&index===current?2:1;cache.delete(quality===2?page.full:page.preview);states[index].requested.delete(quality);ensure(index,quality,-1);});
      figure.append(image,status,retry,el('figcaption','',`${index+1} / ${data.pages.length} · 原文页码 ${page.sourcePage??index+1}`));list.append(figure);figures.push(figure);states.push({page,image,figure,status,retry,shown:0,requested:new Set()});
    });
    function alignPage(index){
      const header=document.querySelector('.site-header').getBoundingClientRect().height;
      const pageBar=document.querySelector('.module-window-header').getBoundingClientRect().height;
      const offset=header+pageBar+(controls||toolbar).getBoundingClientRect().height+12;
      window.scrollTo({top:Math.max(0,figures[index].getBoundingClientRect().top+window.scrollY-offset),left:0,behavior:'instant'});
    }
    function jump(){current=Number(select.value);prioritize(current);ensure(current,zoomed?2:1,-1);alignPage(current);if(canPrefetch())ensure(current+1,1,3);}
    select.addEventListener('change',jump);
    zoom.addEventListener('click',()=>{
      current=Number(select.value);zoomed=!zoomed;viewer.classList.toggle('is-zoomed',zoomed);zoom.setAttribute('aria-pressed',String(zoomed));zoom.textContent=zoomed?'完整预览':'高清阅读';
      prioritize(current);
      ensure(current,zoomed?2:1,-1);alignPage(current);
      if(!zoomed)states.forEach(state=>{if(state.shown)state.status.hidden=true;});
    });
    (controls||viewer).append(toolbar);
    viewer.append(el('p','reader-note','点击“高清阅读”可查看清晰页面，也可下载 PDF。'),list);
    const observer='IntersectionObserver' in window?new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){const index=figures.indexOf(entry.target);ensure(index,1,1);}},{rootMargin:'200px 0px',threshold:0}):null;
    figures.forEach(figure=>observer?.observe(figure));
    const scroll=()=>{if(!scheduled){scheduled=true;requestAnimationFrame(update);}};window.addEventListener('scroll',scroll,{passive:true});
    cleanup=()=>{observer?.disconnect();window.removeEventListener('scroll',scroll);states.forEach(state=>{clearTimeout(state.timer);state.image.onload=state.image.onerror=null;});};
    ensure(0,1,-1);if(canPrefetch())ensure(1,1,3);
    return toolbar;
  }
  function mountEdition(viewer,info,download){
    viewer.classList.add('experience-reader');
    let edition=window.BUFF_READING?.[info.url];
    if(!edition&&info.url.includes('buff-ysu-')){
      const sprint=info.url.includes('sprint-introduction');
      const courses=(window.BUFF_CONTENT?.courses || []).filter(course=>(sprint?['sprint-course','sprint-papers']:['full-course','intensive-course','qa-course']).includes(course.id));
      edition={intro:'课程说明网页整理版。文字直接显示，课程原图和 PDF 下载保留。班型以当前展示与咨询确认为准。',sections:courses.map(course=>({title:course.title,paragraphs:[course.audience,...course.topics,...(course.pricing || []).map(row=>`${row.label}：¥${row.price}。${row.note}。`),...(course.services || []),course.offer].filter(Boolean)}))};
    }
    if(!edition)return mount(viewer,info,download);
    const fullExperience = manifest[info.url]?.kind === 'experience';
    const actions=el('div','reader-toolbar reader-edition-actions'),textButton=el('button','',fullExperience?'文字整理':'文字阅读'),imageButton=el('button','',fullExperience?'完整原文':'原图预览');
    [textButton,imageButton].forEach(button=>button.type='button');
    actions.append(...(fullExperience?[imageButton,textButton]:[textButton,imageButton]),download);
    const article=el('article','reading-article'),original=el('div','reading-original');article.dataset.noTranslate='';
    article.append(el('p','reading-edition-note','网页整理版 · 非逐字转录，完整内容可查看原图或下载 PDF'),el('p','reading-intro',edition.intro));
    const toc=el('nav','reading-toc');toc.setAttribute('aria-label','阅读目录');
    edition.sections.forEach((section,index)=>{const block=el('section','reading-section');block.id='reading-part-'+index;const link=el('a','',section.title);link.href='#'+block.id;link.addEventListener('click',event=>{event.preventDefault();block.scrollIntoView({block:'start',behavior:'smooth'});});toc.append(link);block.append(el('h2','',section.title));section.paragraphs.forEach(text=>block.append(el('p','',text)));article.append(block);});
    if(edition.images?.length){const figures=el('section','reading-section');figures.append(el('h2','','原文配图'));edition.images.forEach(path=>{if(!/^assets\/(?:readers|experiences|images|uploads)\/[a-z0-9-]+\.webp$/.test(path))return;const figure=el('figure'),image=el('img');image.src=assetURL(path);image.alt=info.title+' · 原文公开配图';image.loading='lazy';image.decoding='async';figure.append(image,el('figcaption','','原文公开配图，保留原有隐私遮挡。'));figures.append(figure);});article.append(figures);}
    const controls=el('div','reading-edition-controls');
    controls.append(actions);
    article.insertBefore(toc,article.children[2] || null);
    viewer.append(controls,article,original);
    let pageToolbar;
    const show=(images, scroll=true)=>{
      article.hidden=images;
      original.hidden=!images;
      textButton.setAttribute('aria-pressed',String(!images));
      imageButton.setAttribute('aria-pressed',String(images));
      if(images&&!pageToolbar)pageToolbar=mount(original,info,null,controls);
      if(pageToolbar)pageToolbar.hidden=!images;
      if(scroll)viewer.scrollIntoView({block:'start'});
    };
    textButton.addEventListener('click',()=>show(false));imageButton.addEventListener('click',()=>show(true));
    show(fullExperience, false);
  }
  window.BUFF_READER={has:url=>!!manifest[url]||!!window.BUFF_READING?.[url],mount:mountEdition,reset,prefetch:()=>{}};
})();
