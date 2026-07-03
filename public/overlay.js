const movie = document.getElementById("movie");
let isPlaying = false;

async function playNext() {
  if (isPlaying) {
    return;
  }

  try {
    const res = await fetch("/next?t=" + Date.now());
    const item = await res.json();

    if (!item || !item.video) {
      return;
    }

    isPlaying = true;
    movie.pause();
    movie.src = item.video + "?t=" + Date.now();
    movie.style.display = "block";
    movie.currentTime = 0;
    await movie.play();
  } catch (error) {
    console.error("overlay update failed", error);
    isPlaying = false;
  }
}

movie.addEventListener("ended", () => {
  movie.style.display = "none";
  movie.removeAttribute("src");
  movie.load();
  isPlaying = false;
  playNext();
});

setInterval(playNext, 300);
