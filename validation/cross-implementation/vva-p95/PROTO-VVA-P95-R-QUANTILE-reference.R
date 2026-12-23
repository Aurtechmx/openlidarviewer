# Reference side of PROTO-VVA-P95-R-QUANTILE: the 95th percentile of absolute
# residuals, from the raw coordinates of the fixture.
#
#   Rscript PROTO-VVA-P95-R-QUANTILE-reference.R [fixtureDir]
#
# Hold-out path: terra medians the training points of each cell and interpolates
# between the four cell centres around each test point; stats::quantile type 7.
# Checkpoint path: terra reads the cell under each checkpoint;
# stats::quantile type 1.
#
# On the study fixture beside this file the script refuses to start unless the
# protocol, the fixture, this script and the comparison test are committed.
suppressPackageStartupMessages({library(terra); library(jsonlite)})

arg <- commandArgs(trailingOnly = TRUE)
self <- sub("^--file=", "", grep("^--file=", commandArgs(FALSE), value = TRUE))
own <- normalizePath(dirname(self))
dir <- if (length(arg) > 0) arg[1] else own
id <- "PROTO-VVA-P95-R-QUANTILE"
at <- function(name) file.path(dir, paste0(id, "-", name))
inputs <- c("cases.json", "holdout-points.csv", "checkpoint-terrain.csv", "checkpoints.csv")

frozen <- c(
  paste0("validation/protocols/", id, ".protocol.json"), paste0("tests/", id, ".test.ts"),
  paste0("validation/cross-implementation/vva-p95/", id, "-", c(inputs, "make-fixture.mjs", "reference.R")))
git <- function(...) {
  out <- system2("git", c("-C", shQuote(normalizePath(file.path(own, "../../.."))), ...), stdout = TRUE)
  if (!is.null(attr(out, "status"))) stop("git failed: ", paste(c(...), collapse = " "))
  out
}
# The commit that holds the frozen files; stops when any is new or edited.
frozen_at <- function() {
  for (path in frozen) if (length(git("ls-tree", "HEAD", "--", path)) == 0)
    stop(path, " is not committed; commit the study files before running the reference.")
  if (length(git("status", "--porcelain", "--", frozen)) > 0)
    stop("a study file differs from HEAD; commit it before running the reference.")
  git("log", "-1", "--format=%H", "--", frozen)
}
commit <- if (normalizePath(dir) == own) frozen_at() else NA

cases <- fromJSON(at("cases.json"), simplifyDataFrame = FALSE)
pts <- read.csv(at("holdout-points.csv"))
terrain <- read.csv(at("checkpoint-terrain.csv"))
checks <- read.csv(at("checkpoints.csv"), colClasses = c(id = "character", stratum = "character"))
p <- cases$probability

grid <- function(x0, y0, cell, cols, rows) {
  rast(xmin = x0, xmax = x0 + cols * cell, ymin = y0, ymax = y0 + rows * cell,
       ncols = cols, nrows = rows, crs = "")
}
figures <- list()
add <- function(case, group, path, type, residual) {
  figures[[length(figures) + 1]] <<- list(
    case = case, group = group, path = path, n = length(residual), quantileType = type,
    p95 = unname(quantile(abs(residual), p, type = type)))
}

for (c in cases$holdout) {
  d <- pts[pts$case == c$id, ]
  yup <- c$upAxis == "y"
  h2 <- if (yup) d$z else d$y
  v <- (if (yup) d$y else d$z) * c$verticalUnitToMetres
  train <- d$role == "train"
  r <- grid(c$gridOrigin[1], c$gridOrigin[2], c$cell, c$cols, c$rows)
  s <- rasterize(cbind(d$x, h2)[train, , drop = FALSE], r, values = v[train], fun = median)
  z <- extract(s, cbind(d$x, h2)[!train, , drop = FALSE], method = "bilinear")[, 1]
  stopifnot(length(z) == c$tests, !anyNA(z))
  add(c$id, "pooled", "hold-out", 7, v[!train] - z)
}

for (c in cases$checkpoint) {
  r <- grid(c$origin[1], c$origin[2], c$cell, c$cols, c$rows)
  g <- terrain[terrain$case == c$id, ]
  values(r) <- NA_real_
  r[cellFromRowCol(r, c$rows - g$row, g$col + 1)] <- g$z
  k <- checks[checks$case == c$id, ]
  res <- extract(r, cbind(k$x, k$y), method = "simple")[, 1] - k$z
  use <- k$usage == "independent" & !is.na(res)
  for (f in c$figures) {
    take <- use & (f$group == "pooled" | k$stratum == f$group)
    stopifnot(sum(take) == f$n)
    add(c$id, f$group, "checkpoint", 1, res[take])
  }
}

write_json(list(
  protocolId = id, frozenCommit = commit, rVersion = R.version.string, terraVersion = as.character(packageVersion("terra")),
  inputs = as.list(setNames(unname(tools::sha256sum(at(inputs))), paste0(id, "-", inputs))),
  figures = figures), at("reference.json"), auto_unbox = TRUE, digits = NA, pretty = TRUE)
