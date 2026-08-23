const express = import("express");
const fs = import("fs");
const fsp = import("fs/promises");
const path = import("path");

const app = express();
app.use(express.json({ limit: "10mb" }));

const PORT = process.env.PORT || 3210;
const ROOT_DIR = process.env.ROOT_DIR
  ? path.resolve(process.env.ROOT_DIR)
  : path.resolve(__dirname, "shared");

if (!fs.existsSync(ROOT_DIR)) {
  fs.mkdirSync(ROOT_DIR, { recursive: true });
}

function safePath(userPath = "") {
  if (typeof userPath !== "string") {
    throw new Error("Invalid path");
  }

  const target = path.resolve(ROOT_DIR, userPath);
  const relative = path.relative(ROOT_DIR, target);

  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    const error = new Error("Access outside ROOT_DIR is not allowed");
    error.status = 403;
    throw error;
  }

  return target;
}

async function rejectSymlink(targetPath) {
  let current = ROOT_DIR;
  const relative = path.relative(ROOT_DIR, targetPath);

  if (!relative) return;

  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);

    try {
      const stat = await fsp.lstat(current);

      if (stat.isSymbolicLink()) {
        const error = new Error("Symbolic links are not allowed");
        error.status = 403;
        throw error;
      }
    } catch (error) {
      if (error.code === "ENOENT") {
        return;
      }

      throw error;
    }
  }
}

async function getSafePath(userPath = "") {
  const target = safePath(userPath);
  await rejectSymlink(target);
  return target;
}

app.get("/files", async (req, res, next) => {
  try {
    const target = await getSafePath(req.query.path || "");
    const stat = await fsp.stat(target);

    if (!stat.isDirectory()) {
      return res.status(400).json({ error: "Not a directory" });
    }

    const entries = await fsp.readdir(target, { withFileTypes: true });

    const result = [];

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;

      const fullPath = path.join(target, entry.name);
      const entryStat = await fsp.stat(fullPath);

      result.push({
        name: entry.name,
        path: path.relative(ROOT_DIR, fullPath).replaceAll("\\", "/"),
        type: entry.isDirectory() ? "directory" : "file",
        size: entry.isFile() ? entryStat.size : null,
      });
    }

    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.get("/file", async (req, res, next) => {
  try {
    if (!req.query.path) {
      return res.status(400).json({ error: "path is required" });
    }

    const target = await getSafePath(req.query.path);
    const stat = await fsp.stat(target);

    if (!stat.isFile()) {
      return res.status(400).json({ error: "Not a file" });
    }

    const content = await fsp.readFile(target, "utf8");

    res.json({
      path: path.relative(ROOT_DIR, target).replaceAll("\\", "/"),
      content,
    });
  } catch (error) {
    next(error);
  }
});

app.put("/file", async (req, res, next) => {
  try {
    const { path: userPath, content } = req.body;

    if (!userPath || typeof content !== "string") {
      return res.status(400).json({
        error: "path and content are required",
      });
    }

    const target = await getSafePath(userPath);

    if (target === ROOT_DIR) {
      return res.status(403).json({
        error: "Cannot overwrite ROOT_DIR",
      });
    }

    const parent = path.dirname(target);

    await fsp.mkdir(parent, { recursive: true });
    await rejectSymlink(parent);

    await fsp.writeFile(target, content, "utf8");

    res.json({
      ok: true,
      path: path.relative(ROOT_DIR, target).replaceAll("\\", "/"),
    });
  } catch (error) {
    next(error);
  }
});

app.post("/directory", async (req, res, next) => {
  try {
    const { path: userPath } = req.body;

    if (!userPath) {
      return res.status(400).json({ error: "path is required" });
    }

    const target = await getSafePath(userPath);

    await fsp.mkdir(target, { recursive: true });
    await rejectSymlink(target);

    res.json({
      ok: true,
      path: path.relative(ROOT_DIR, target).replaceAll("\\", "/"),
    });
  } catch (error) {
    next(error);
  }
});

app.post("/move", async (req, res, next) => {
  try {
    const { from, to } = req.body;

    if (!from || !to) {
      return res.status(400).json({
        error: "from and to are required",
      });
    }

    const source = await getSafePath(from);
    const destination = await getSafePath(to);

    if (source === ROOT_DIR || destination === ROOT_DIR) {
      return res.status(403).json({
        error: "Cannot move ROOT_DIR",
      });
    }

    await fsp.mkdir(path.dirname(destination), { recursive: true });
    await rejectSymlink(path.dirname(destination));

    await fsp.rename(source, destination);

    res.json({
      ok: true,
      from: path.relative(ROOT_DIR, source).replaceAll("\\", "/"),
      to: path.relative(ROOT_DIR, destination).replaceAll("\\", "/"),
    });
  } catch (error) {
    next(error);
  }
});

app.delete("/path", async (req, res, next) => {
  try {
    if (!req.query.path) {
      return res.status(400).json({ error: "path is required" });
    }

    const target = await getSafePath(req.query.path);

    if (target === ROOT_DIR) {
      return res.status(403).json({
        error: "Cannot delete ROOT_DIR",
      });
    }

    const stat = await fsp.stat(target);

    if (stat.isDirectory()) {
      await fsp.rm(target, {
        recursive: req.query.recursive === "true",
        force: false,
      });
    } else {
      await fsp.unlink(target);
    }

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.use((error, req, res, next) => {
  if (error.code === "ENOENT") {
    return res.status(404).json({ error: "Not found" });
  }

  if (error.code === "EACCES" || error.code === "EPERM") {
    return res.status(403).json({ error: "Permission denied" });
  }

  res.status(error.status || 500).json({
    error: error.message || "Internal server error",
  });
});

app.listen(PORT, "127.0.0.1", () => {
  console.log(`File API running on http://127.0.0.1:${PORT}`);
  console.log(`ROOT_DIR: ${ROOT_DIR}`);
});