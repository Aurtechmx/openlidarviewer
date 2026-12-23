# Reference side of PROTO-VVA-P95-USGS-CONTRACTOR-R: accuracy statistics of the
# published DEM minus checkpoint differences, in base R, from the zip itself.
#
#   Rscript PROTO-VVA-P95-USGS-CONTRACTOR-R-reference.R <zip> [studyDir]
#
# sf (GDAL) reads the shapefile. When the file differs from the -expected.json
# values the script stops and writes nothing: the study is then recorded as not
# run. The table written by the extract script is compared with the file and
# enters no figure.
suppressPackageStartupMessages({library(sf); library(jsonlite)})

id <- "PROTO-VVA-P95-USGS-CONTRACTOR-R"
arg <- commandArgs(trailingOnly = TRUE)
self <- sub("^--file=", "", grep("^--file=", commandArgs(FALSE), value = TRUE))
halt <- function(...) stop(id, ": study not run. ", ..., call. = FALSE)
if (length(arg) < 1) halt("Give the path of the downloaded zip.")
zip <- normalizePath(arg[1])
dir <- if (length(arg) > 1) arg[2] else dirname(self)
at <- function(name) file.path(dir, paste0(id, "-", name))
want <- fromJSON(at("expected.json"))

if (file.size(zip) != want$sourceBytes) halt("The zip has ", file.size(zip), " bytes, expected ", want$sourceBytes, ".")
shp <- grep("\\.shp$", unzip(zip, list = TRUE)$Name, value = TRUE, ignore.case = TRUE)
shp <- shp[!startsWith(shp, "__MACOSX")]
if (length(shp) != 1) halt("The zip holds ", length(shp), " shapefiles, expected 1.")
d <- st_read(paste0("/vsizip/", zip, "/", shp), quiet = TRUE, stringsAsFactors = FALSE)

if (nrow(d) != want$points) halt("The layer has ", nrow(d), " points, expected ", want$points, ".")
if (!all(st_geometry_type(d) == "POINT")) halt("The layer does not hold single points.")
crs <- st_crs(d)
if (!grepl("+proj=aea", crs$proj4string, fixed = TRUE)) halt("The projection is not Albers.")
if (!grepl("+units=m ", paste0(crs$proj4string, " "), fixed = TRUE)) halt("The projection unit is not the metre.")
if (!grepl("NAD_?1983|NAD83|North[ _]American[ _](Datum[ _])?1983", crs$wkt, ignore.case = TRUE)) halt("The datum is not NAD83.")

a <- st_drop_geometry(d)
r <- a[[want$residualField]]
if (!is.numeric(r)) halt("No numeric field ", want$residualField, ". Fields: ", paste(names(a), collapse = ", "), ".")
if (any(!is.finite(r))) halt(want$residualField, " has ", sum(!is.finite(r)), " rows without a number.")
half <- 0.5 * 10^-want$rangeDecimals + 1e-9
if (abs(min(r) - want$minimum) > half || abs(max(r) - want$maximum) > half) {
  halt(want$residualField, " spans ", min(r), " to ", max(r), ", expected ", want$minimum, " to ", want$maximum, ".")
}

splits <- list()
for (f in names(a)) {
  v <- trimws(as.character(a[[f]]))
  n <- table(v, useNA = "ifany")
  if (length(n) != 2 || anyNA(v) || any(v == "")) next
  if (!setequal(as.integer(n), unlist(want$strata))) next
  g <- names(want$strata)[match(as.integer(n[v]), unlist(want$strata))]
  splits[[length(splits) + 1]] <- g
}
splits <- unique(splits)
if (length(splits) != 1) halt(length(splits), " fields split the points ", paste(unlist(want$strata), collapse = " and "), ", expected 1.")
g <- splits[[1]]

csv <- read.csv(at("residuals.csv"))
if (nrow(csv) != nrow(a) || any(csv$stratum != g) || max(abs(csv$elev_delta_m - r)) > 1e-12) {
  halt("The extracted table differs from the shapefile.")
}

# Checkpoint path: DEM minus checkpoint, every rank statistic by nearest rank (type 1).
# Hold-out path: point minus surface, so the sign is reversed; type 7, R's default.
q1 <- function(x, p) unname(quantile(x, p, type = 1))
rms <- function(x) sqrt(mean(x^2))
figures <- list()
add <- function(path, group, n, values) for (s in names(values)) {
  figures[[length(figures) + 1]] <<- list(path = path, group = group, statistic = s, n = n, value = values[[s]])
}
for (group in c("pooled", names(want$strata))) {
  x <- if (group == "pooled") r else r[g == group]
  add("checkpoint", group, length(x), list(
    bias = mean(x), rmse = rms(x), median = q1(x, 0.5),
    nmad = 1.4826 * q1(abs(x - q1(x, 0.5)), 0.5), p95 = q1(abs(x), 0.95)))
  h <- -x
  add("hold-out", group, length(h), list(
    bias = mean(h), rmse = rms(h), nmad = mad(h, constant = 1.4826),
    p95 = unname(quantile(abs(h), 0.95)), nva95 = 1.96 * rms(h)))
}

write_json(list(
  protocolId = id, rVersion = R.version.string, sfVersion = as.character(packageVersion("sf")),
  gdalVersion = unname(sf_extSoftVersion()["GDAL"]),
  sourceSha256 = unname(tools::sha256sum(zip)), sourceBytes = file.size(zip),
  inputs = as.list(setNames(unname(tools::sha256sum(at(c("expected.json", "residuals.csv")))), paste0(id, c("-expected.json", "-residuals.csv")))),
  figures = figures), at("reference.json"), auto_unbox = TRUE, digits = NA, pretty = TRUE)
