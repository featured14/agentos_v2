process.on("message", ([mode]) => {
  if (mode === "crash") process.exit(1);
  if (mode === "hang") return;
  process.send({
    vectors: [[process.pid]],
    rss: mode === "rss" ? 1_100_000_001 : 1,
  });
});
