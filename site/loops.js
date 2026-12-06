// Looping clip in the hero. The markup starts it paused on its poster with
// native controls, so it works without JavaScript. This swaps those controls
// for one Play/Pause button, plays the clip only while it is on screen and no
// demo dialog is open, and leaves it paused under reduced motion or Save-Data
// until the visitor presses Play.
(function () {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const saveData = Boolean(navigator.connection && navigator.connection.saveData);
  const dialog = document.getElementById('demo-dialog');
  const clips = [];

  function shouldPlay(clip) {
    if (clip.userPaused || (dialog && dialog.open)) return false;
    // Autoplay waits for a quarter of the clip to be on screen; a Play press
    // only needs some of it showing.
    if (clip.userPlayed) return clip.ratio > 0;
    return clip.ratio >= 0.25 && !reduceMotion.matches && !saveData;
  }

  function update(clip) {
    if (shouldPlay(clip)) {
      if (clip.video.paused) {
        const playing = clip.video.play();
        if (playing) playing.catch(() => {});
      }
    } else if (!clip.video.paused) {
      clip.video.pause();
    }
  }

  document.querySelectorAll('.loop').forEach((figure) => {
    const video = figure.querySelector('video');
    const button = figure.querySelector('.loop-toggle');
    if (!video || !button) return;
    const state = button.querySelector('.loop-state');
    const clip = { video, ratio: 0, userPaused: false, userPlayed: false };

    video.muted = true;
    video.controls = false;
    button.hidden = false;

    const label = () => {
      state.textContent = video.paused ? 'Play' : 'Pause';
      button.toggleAttribute('data-playing', !video.paused);
    };
    video.addEventListener('play', label);
    video.addEventListener('pause', label);

    button.addEventListener('click', () => {
      const play = video.paused;
      clip.userPaused = !play;
      clip.userPlayed = play;
      update(clip);
    });

    clips.push(clip);
  });

  if (!clips.length) return;
  const updateAll = () => clips.forEach(update);

  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        const clip = clips.find((c) => c.video === entry.target);
        if (!clip) return;
        clip.ratio = entry.isIntersecting ? entry.intersectionRatio : 0;
        update(clip);
      });
    }, { threshold: [0, 0.25] });
    clips.forEach((clip) => observer.observe(clip.video));
  } else {
    clips.forEach((clip) => { clip.ratio = 1; });
    updateAll();
  }

  if (dialog) {
    new MutationObserver(updateAll).observe(dialog, { attributes: true, attributeFilter: ['open'] });
  }
  if (reduceMotion.addEventListener) reduceMotion.addEventListener('change', updateAll);
})();
