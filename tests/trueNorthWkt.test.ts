/**
 * trueNorthWkt.test.ts: true north on a projected CRS OLV holds no projection
 * definition for, read from the CRS's own WKT.
 *
 * Reference: PROJ 9.8.1. The WKT strings are the output of
 *
 *   projinfo -q -o WKT1_GDAL --single-line EPSG:2227
 *   projinfo -q -o WKT2_2019 --single-line EPSG:2227
 *   projinfo -q -o WKT2_2019 --single-line "EPSG:2227+5703"
 *
 * and the same for the other codes. Each point is from `proj -V`, e.g.
 *
 *   echo "-122.39868506 37.78262687" | proj -V EPSG:2227
 *
 * gives Easting 6013000.00, Northing 2113000.00 (US survey feet) and
 * Convergence -1.16243582. PROJ's convergence is the angle of grid north east
 * of true north, so OLV's angle of true north from grid north (clockwise
 * positive) is its negative. Polar stereographic and Krovak East North are in
 * trueNorthPolarKrovak.test.ts.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { trueNorthFromGridDeg, hasProjectionFor } from '../src/export/sheetKit/trueNorth';
import { epsgToProj4 } from '../src/convert/epsg';
import { convergenceSentence, gridConvergenceAt } from '../src/geo/gridConvergence';
import { northFrameOf, scanConvergence, scanConvergenceNote, type ScanConvergenceSource } from '../src/app/scanConvergence';
import { sheetTrueNorth, styledSheetInputs } from '../src/export/sheetKit/sheetInputs';
import { reliefNorthNote } from '../src/ui/analyseSurfaceTiles';
import { pickedUnitFrame, type Measurement, type MeasureUnitFrame, type Vec3 } from '../src/render/measure/types';
import { measureUnitFrameOf } from '../src/app/measurementExportFrame';
import { bindMeasureUnitFrames } from '../src/app/measureLayerUnits';
import type { PointCloud } from '../src/model/PointCloud';
import { CrsService } from '../src/geo/CrsService';
import { crsFromWkt } from '../src/io/crs';
import { installFakeDom } from './support/measurePanelDom';
import { WKT1_2227 } from './helpers/wkt2227';

beforeAll(() => installFakeDom({ ns: true }));

const WKT2_2227 =
  "PROJCRS[\"NAD83 / California zone 3 (ftUS)\",BASEGEOGCRS[\"NAD83\",DATUM[\"North American Datum 1983\",ELLIPSOID[\"GRS 1980\",6378137,298.257222101,LENGTHUNIT[\"metre\",1]]],PRIMEM[\"Greenwich\",0,ANGLEUNIT[\"degree\",0.0174532925199433]],ID[\"EPSG\",4269]],CONVERSION[\"SPCS83 California zone 3 (US survey foot)\",METHOD[\"Lambert Conic Conformal (2SP)\",ID[\"EPSG\",9802]],PARAMETER[\"Latitude of false origin\",36.5,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8821]],PARAMETER[\"Longitude of false origin\",-120.5,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8822]],PARAMETER[\"Latitude of 1st standard parallel\",38.4333333333333,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8823]],PARAMETER[\"Latitude of 2nd standard parallel\",37.0666666666667,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8824]],PARAMETER[\"Easting at false origin\",6561666.667,LENGTHUNIT[\"US survey foot\",0.304800609601219],ID[\"EPSG\",8826]],PARAMETER[\"Northing at false origin\",1640416.667,LENGTHUNIT[\"US survey foot\",0.304800609601219],ID[\"EPSG\",8827]]],CS[Cartesian,2],AXIS[\"easting (X)\",east,ORDER[1],LENGTHUNIT[\"US survey foot\",0.304800609601219]],AXIS[\"northing (Y)\",north,ORDER[2],LENGTHUNIT[\"US survey foot\",0.304800609601219]],USAGE[SCOPE[\"Engineering survey, topographic mapping.\"],AREA[\"United States (USA) - California - counties Alameda; Calaveras; Contra Costa; Madera; Marin; Mariposa; Merced; Mono; San Francisco; San Joaquin; San Mateo; Santa Clara; Santa Cruz; Stanislaus; Tuolumne.\"],BBOX[36.73,-123.02,38.71,-117.83]],ID[\"EPSG\",2227]]";
const WKT2_2227_NAVD88 =
  "COMPOUNDCRS[\"NAD83 / California zone 3 (ftUS) + NAVD88 height\",PROJCRS[\"NAD83 / California zone 3 (ftUS)\",BASEGEOGCRS[\"NAD83\",DATUM[\"North American Datum 1983\",ELLIPSOID[\"GRS 1980\",6378137,298.257222101,LENGTHUNIT[\"metre\",1]]],PRIMEM[\"Greenwich\",0,ANGLEUNIT[\"degree\",0.0174532925199433]],ID[\"EPSG\",4269]],CONVERSION[\"SPCS83 California zone 3 (US survey foot)\",METHOD[\"Lambert Conic Conformal (2SP)\",ID[\"EPSG\",9802]],PARAMETER[\"Latitude of false origin\",36.5,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8821]],PARAMETER[\"Longitude of false origin\",-120.5,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8822]],PARAMETER[\"Latitude of 1st standard parallel\",38.4333333333333,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8823]],PARAMETER[\"Latitude of 2nd standard parallel\",37.0666666666667,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8824]],PARAMETER[\"Easting at false origin\",6561666.667,LENGTHUNIT[\"US survey foot\",0.304800609601219],ID[\"EPSG\",8826]],PARAMETER[\"Northing at false origin\",1640416.667,LENGTHUNIT[\"US survey foot\",0.304800609601219],ID[\"EPSG\",8827]]],CS[Cartesian,2],AXIS[\"easting (X)\",east,ORDER[1],LENGTHUNIT[\"US survey foot\",0.304800609601219]],AXIS[\"northing (Y)\",north,ORDER[2],LENGTHUNIT[\"US survey foot\",0.304800609601219]],USAGE[SCOPE[\"Engineering survey, topographic mapping.\"],AREA[\"United States (USA) - California - counties Alameda; Calaveras; Contra Costa; Madera; Marin; Mariposa; Merced; Mono; San Francisco; San Joaquin; San Mateo; Santa Clara; Santa Cruz; Stanislaus; Tuolumne.\"],BBOX[36.73,-123.02,38.71,-117.83]],ID[\"EPSG\",2227]],VERTCRS[\"NAVD88 height\",VDATUM[\"North American Vertical Datum 1988\"],CS[vertical,1],AXIS[\"gravity-related height (H)\",up,LENGTHUNIT[\"metre\",1]],USAGE[SCOPE[\"Geodesy, engineering survey, topographic mapping.\"],AREA[\"Mexico - onshore. United States (USA) - CONUS and Alaska - onshore - Alabama; Alaska; Arizona; Arkansas; California; Colorado; Connecticut; Delaware; Florida; Georgia; Idaho; Illinois; Indiana; Iowa; Kansas; Kentucky; Louisiana; Maine; Maryland; Massachusetts; Michigan; Minnesota; Mississippi; Missouri; Montana; Nebraska; Nevada; New Hampshire; New Jersey; New Mexico; New York; North Carolina; North Dakota; Ohio; Oklahoma; Oregon; Pennsylvania; Rhode Island; South Carolina; South Dakota; Tennessee; Texas; Utah; Vermont; Virginia; Washington; West Virginia; Wisconsin; Wyoming.\"],BBOX[14.51,172.42,71.4,-66.91]],ID[\"EPSG\",5703]]]";
const WKT2_2193 =
  "PROJCRS[\"NZGD2000 / New Zealand Transverse Mercator 2000\",BASEGEOGCRS[\"NZGD2000\",DATUM[\"New Zealand Geodetic Datum 2000\",ELLIPSOID[\"GRS 1980\",6378137,298.257222101,LENGTHUNIT[\"metre\",1]]],PRIMEM[\"Greenwich\",0,ANGLEUNIT[\"degree\",0.0174532925199433]],ID[\"EPSG\",4167]],CONVERSION[\"New Zealand Transverse Mercator 2000\",METHOD[\"Transverse Mercator\",ID[\"EPSG\",9807]],PARAMETER[\"Latitude of natural origin\",0,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8801]],PARAMETER[\"Longitude of natural origin\",173,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8802]],PARAMETER[\"Scale factor at natural origin\",0.9996,SCALEUNIT[\"unity\",1],ID[\"EPSG\",8805]],PARAMETER[\"False easting\",1600000,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8806]],PARAMETER[\"False northing\",10000000,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8807]]],CS[Cartesian,2],AXIS[\"northing (N)\",north,ORDER[1],LENGTHUNIT[\"metre\",1]],AXIS[\"easting (E)\",east,ORDER[2],LENGTHUNIT[\"metre\",1]],USAGE[SCOPE[\"Engineering survey, topographic mapping.\"],AREA[\"New Zealand - North Island, South Island, Stewart Island - onshore.\"],BBOX[-47.33,166.37,-34.1,178.63]],ID[\"EPSG\",2193]]";
const WKT2_3844 =
  "PROJCRS[\"Pulkovo 1942(58) / Stereo70\",BASEGEOGCRS[\"Pulkovo 1942(58)\",DATUM[\"Pulkovo 1942(58)\",ELLIPSOID[\"Krassowsky 1940\",6378245,298.3,LENGTHUNIT[\"metre\",1]]],PRIMEM[\"Greenwich\",0,ANGLEUNIT[\"degree\",0.0174532925199433]],ID[\"EPSG\",4179]],CONVERSION[\"Stereo 70\",METHOD[\"Oblique Stereographic\",ID[\"EPSG\",9809]],PARAMETER[\"Latitude of natural origin\",46,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8801]],PARAMETER[\"Longitude of natural origin\",25,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8802]],PARAMETER[\"Scale factor at natural origin\",0.99975,SCALEUNIT[\"unity\",1],ID[\"EPSG\",8805]],PARAMETER[\"False easting\",500000,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8806]],PARAMETER[\"False northing\",500000,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8807]]],CS[Cartesian,2],AXIS[\"northing (X)\",north,ORDER[1],LENGTHUNIT[\"metre\",1]],AXIS[\"easting (Y)\",east,ORDER[2],LENGTHUNIT[\"metre\",1]],USAGE[SCOPE[\"Cadastre, engineering survey, topographic mapping.\"],AREA[\"Romania - onshore and offshore.\"],BBOX[43.44,20.26,48.27,31.41]],ID[\"EPSG\",3844]]";
const WKT2_2056 =
  "PROJCRS[\"CH1903+ / LV95\",BASEGEOGCRS[\"CH1903+\",DATUM[\"CH1903+\",ELLIPSOID[\"Bessel 1841\",6377397.155,299.1528128,LENGTHUNIT[\"metre\",1]]],PRIMEM[\"Greenwich\",0,ANGLEUNIT[\"degree\",0.0174532925199433]],ID[\"EPSG\",4150]],CONVERSION[\"Swiss Oblique Mercator 1995\",METHOD[\"Hotine Oblique Mercator (variant B)\",ID[\"EPSG\",9815]],PARAMETER[\"Latitude of projection centre\",46.9524055555556,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8811]],PARAMETER[\"Longitude of projection centre\",7.43958333333333,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8812]],PARAMETER[\"Azimuth at projection centre\",90,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8813]],PARAMETER[\"Angle from Rectified to Skew Grid\",90,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8814]],PARAMETER[\"Scale factor at projection centre\",1,SCALEUNIT[\"unity\",1],ID[\"EPSG\",8815]],PARAMETER[\"Easting at projection centre\",2600000,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8816]],PARAMETER[\"Northing at projection centre\",1200000,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8817]]],CS[Cartesian,2],AXIS[\"(E)\",east,ORDER[1],LENGTHUNIT[\"metre\",1]],AXIS[\"(N)\",north,ORDER[2],LENGTHUNIT[\"metre\",1]],USAGE[SCOPE[\"Cadastre, engineering survey, topographic mapping (large and medium scale).\"],AREA[\"Liechtenstein; Switzerland.\"],BBOX[45.81,5.95,47.81,10.5]],ID[\"EPSG\",2056]]";
const WKT2_3035 =
  "PROJCRS[\"ETRS89-extended / LAEA Europe\",BASEGEOGCRS[\"ETRS89\",ENSEMBLE[\"European Terrestrial Reference System 1989 ensemble\",MEMBER[\"European Terrestrial Reference Frame 1989\"],MEMBER[\"European Terrestrial Reference Frame 1990\"],MEMBER[\"European Terrestrial Reference Frame 1991\"],MEMBER[\"European Terrestrial Reference Frame 1992\"],MEMBER[\"European Terrestrial Reference Frame 1993\"],MEMBER[\"European Terrestrial Reference Frame 1994\"],MEMBER[\"European Terrestrial Reference Frame 1996\"],MEMBER[\"European Terrestrial Reference Frame 1997\"],MEMBER[\"European Terrestrial Reference Frame 2000\"],MEMBER[\"European Terrestrial Reference Frame 2005\"],MEMBER[\"European Terrestrial Reference Frame 2014\"],MEMBER[\"European Terrestrial Reference Frame 2020\"],ELLIPSOID[\"GRS 1980\",6378137,298.257222101,LENGTHUNIT[\"metre\",1]],ENSEMBLEACCURACY[0.1]],PRIMEM[\"Greenwich\",0,ANGLEUNIT[\"degree\",0.0174532925199433]],ID[\"EPSG\",4258]],CONVERSION[\"Europe Equal Area 2001\",METHOD[\"Lambert Azimuthal Equal Area\",ID[\"EPSG\",9820]],PARAMETER[\"Latitude of natural origin\",52,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8801]],PARAMETER[\"Longitude of natural origin\",10,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8802]],PARAMETER[\"False easting\",4321000,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8806]],PARAMETER[\"False northing\",3210000,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8807]]],CS[Cartesian,2],AXIS[\"northing (Y)\",north,ORDER[1],LENGTHUNIT[\"metre\",1]],AXIS[\"easting (X)\",east,ORDER[2],LENGTHUNIT[\"metre\",1]],USAGE[SCOPE[\"Statistical analysis.\"],AREA[\"Europe - European Union (EU) countries and candidates. Europe - onshore and offshore: Albania; Andorra; Austria; Belgium; Bosnia and Herzegovina; Bulgaria; Croatia; Cyprus; Czechia; Denmark; Estonia; Faroe Islands; Finland; France; Germany; Gibraltar; Greece; Hungary; Iceland; Ireland; Italy; Kosovo; Latvia; Liechtenstein; Lithuania; Luxembourg; Malta; Monaco; Montenegro; Netherlands; North Macedonia; Norway including Svalbard and Jan Mayen; Poland; Portugal including Madeira and Azores; Romania; San Marino; Serbia; Slovakia; Slovenia; Spain including Canary Islands; Sweden; Switzerland; T\u00fcrkiye (Turkey); United Kingdom (UK) including Channel Islands and Isle of Man; Vatican City State.\"],BBOX[24.6,-35.58,84.73,44.83]],ID[\"EPSG\",3035]]";
const WKT2_3577 =
  "PROJCRS[\"GDA94 / Australian Albers\",BASEGEOGCRS[\"GDA94\",DATUM[\"Geocentric Datum of Australia 1994\",ELLIPSOID[\"GRS 1980\",6378137,298.257222101,LENGTHUNIT[\"metre\",1]]],PRIMEM[\"Greenwich\",0,ANGLEUNIT[\"degree\",0.0174532925199433]],ID[\"EPSG\",4283]],CONVERSION[\"Australian Albers\",METHOD[\"Albers Equal Area\",ID[\"EPSG\",9822]],PARAMETER[\"Latitude of false origin\",0,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8821]],PARAMETER[\"Longitude of false origin\",132,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8822]],PARAMETER[\"Latitude of 1st standard parallel\",-18,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8823]],PARAMETER[\"Latitude of 2nd standard parallel\",-36,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8824]],PARAMETER[\"Easting at false origin\",0,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8826]],PARAMETER[\"Northing at false origin\",0,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8827]]],CS[Cartesian,2],AXIS[\"(E)\",east,ORDER[1],LENGTHUNIT[\"metre\",1]],AXIS[\"(N)\",north,ORDER[2],LENGTHUNIT[\"metre\",1]],USAGE[SCOPE[\"Statistical analysis.\"],AREA[\"Australia - Australian Capital Territory; New South Wales; Northern Territory; Queensland; South Australia; Tasmania; Western Australia; Victoria.\"],BBOX[-43.7,112.85,-9.86,153.69]],ID[\"EPSG\",3577]]";
const WKT1_3031 =
  "PROJCS[\"WGS 84 / Antarctic Polar Stereographic\",GEOGCS[\"WGS 84\",DATUM[\"WGS_1984\",SPHEROID[\"WGS 84\",6378137,298.257223563,AUTHORITY[\"EPSG\",\"7030\"]],AUTHORITY[\"EPSG\",\"6326\"]],PRIMEM[\"Greenwich\",0,AUTHORITY[\"EPSG\",\"8901\"]],UNIT[\"degree\",0.0174532925199433,AUTHORITY[\"EPSG\",\"9122\"]],AUTHORITY[\"EPSG\",\"4326\"]],PROJECTION[\"Polar_Stereographic\"],PARAMETER[\"latitude_of_origin\",-71],PARAMETER[\"central_meridian\",0],PARAMETER[\"false_easting\",0],PARAMETER[\"false_northing\",0],UNIT[\"metre\",1,AUTHORITY[\"EPSG\",\"9001\"]],AUTHORITY[\"EPSG\",\"3031\"]]";
const WKT2_3031 =
  "PROJCRS[\"WGS 84 / Antarctic Polar Stereographic\",BASEGEOGCRS[\"WGS 84\",ENSEMBLE[\"World Geodetic System 1984 ensemble\",MEMBER[\"World Geodetic System 1984 (Transit)\"],MEMBER[\"World Geodetic System 1984 (G730)\"],MEMBER[\"World Geodetic System 1984 (G873)\"],MEMBER[\"World Geodetic System 1984 (G1150)\"],MEMBER[\"World Geodetic System 1984 (G1674)\"],MEMBER[\"World Geodetic System 1984 (G1762)\"],MEMBER[\"World Geodetic System 1984 (G2139)\"],MEMBER[\"World Geodetic System 1984 (G2296)\"],ELLIPSOID[\"WGS 84\",6378137,298.257223563,LENGTHUNIT[\"metre\",1]],ENSEMBLEACCURACY[2.0]],PRIMEM[\"Greenwich\",0,ANGLEUNIT[\"degree\",0.0174532925199433]],ID[\"EPSG\",4326]],CONVERSION[\"Antarctic Polar Stereographic\",METHOD[\"Polar Stereographic (variant B)\",ID[\"EPSG\",9829]],PARAMETER[\"Latitude of standard parallel\",-71,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8832]],PARAMETER[\"Longitude of origin\",0,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8833]],PARAMETER[\"False easting\",0,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8806]],PARAMETER[\"False northing\",0,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8807]]],CS[Cartesian,2],AXIS[\"(E)\",north,MERIDIAN[90,ANGLEUNIT[\"degree\",0.0174532925199433]],ORDER[1],LENGTHUNIT[\"metre\",1]],AXIS[\"(N)\",north,MERIDIAN[0,ANGLEUNIT[\"degree\",0.0174532925199433]],ORDER[2],LENGTHUNIT[\"metre\",1]],USAGE[SCOPE[\"Antarctic Digital Database and small scale topographic mapping.\"],AREA[\"Antarctica.\"],BBOX[-90,-180,-60,180]],ID[\"EPSG\",3031]]";
const WKT2_2065 =
  "PROJCRS[\"S-JTSK (Ferro) / Krovak\",BASEGEOGCRS[\"S-JTSK (Ferro)\",DATUM[\"System of the Unified Trigonometrical Cadastral Network (Ferro)\",ELLIPSOID[\"Bessel 1841\",6377397.155,299.1528128,LENGTHUNIT[\"metre\",1]]],PRIMEM[\"Ferro\",-17.6666666666667,ANGLEUNIT[\"degree\",0.0174532925199433]],ID[\"EPSG\",4818]],CONVERSION[\"Krovak\",METHOD[\"Krovak\",ID[\"EPSG\",9819]],PARAMETER[\"Latitude of projection centre\",49.5,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8811]],PARAMETER[\"Longitude of origin\",42.5,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8833]],PARAMETER[\"Co-latitude of cone axis\",30.2881397527778,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",1036]],PARAMETER[\"Latitude of pseudo standard parallel\",78.5,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8818]],PARAMETER[\"Scale factor on pseudo standard parallel\",0.9999,SCALEUNIT[\"unity\",1],ID[\"EPSG\",8819]],PARAMETER[\"False easting\",0,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8806]],PARAMETER[\"False northing\",0,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8807]]],CS[Cartesian,2],AXIS[\"southing (X)\",south,ORDER[1],LENGTHUNIT[\"metre\",1]],AXIS[\"westing (Y)\",west,ORDER[2],LENGTHUNIT[\"metre\",1]],USAGE[SCOPE[\"Cadastre in Czechia.\"],AREA[\"Czechia; Slovakia.\"],BBOX[47.73,12.09,51.06,22.56]],ID[\"EPSG\",2065]]";
const WKT1_22275 =
  "PROJCS[\"Cape / Lo15\",GEOGCS[\"Cape\",DATUM[\"Cape\",SPHEROID[\"Clarke 1880 (Arc)\",6378249.145,293.4663077,AUTHORITY[\"EPSG\",\"7013\"]],AUTHORITY[\"EPSG\",\"6222\"]],PRIMEM[\"Greenwich\",0,AUTHORITY[\"EPSG\",\"8901\"]],UNIT[\"degree\",0.0174532925199433,AUTHORITY[\"EPSG\",\"9122\"]],AUTHORITY[\"EPSG\",\"4222\"]],PROJECTION[\"Transverse_Mercator_South_Orientated\"],PARAMETER[\"latitude_of_origin\",0],PARAMETER[\"central_meridian\",15],PARAMETER[\"scale_factor\",1],PARAMETER[\"false_easting\",0],PARAMETER[\"false_northing\",0],UNIT[\"metre\",1,AUTHORITY[\"EPSG\",\"9001\"]],AUTHORITY[\"EPSG\",\"22275\"]]";
const WKT1_4326 =
  "GEOGCS[\"WGS 84\",DATUM[\"WGS_1984\",SPHEROID[\"WGS 84\",6378137,298.257223563,AUTHORITY[\"EPSG\",\"7030\"]],AUTHORITY[\"EPSG\",\"6326\"]],PRIMEM[\"Greenwich\",0,AUTHORITY[\"EPSG\",\"8901\"]],UNIT[\"degree\",0.0174532925199433,AUTHORITY[\"EPSG\",\"9122\"]],AUTHORITY[\"EPSG\",\"4326\"]]";
const WKT1_4978 =
  "GEOCCS[\"WGS 84\",DATUM[\"WGS_1984\",SPHEROID[\"WGS 84\",6378137,298.257223563,AUTHORITY[\"EPSG\",\"7030\"]],AUTHORITY[\"EPSG\",\"6326\"]],PRIMEM[\"Greenwich\",0,AUTHORITY[\"EPSG\",\"8901\"]],UNIT[\"metre\",1,AUTHORITY[\"EPSG\",\"9001\"]],AXIS[\"Geocentric X\",OTHER],AXIS[\"Geocentric Y\",OTHER],AXIS[\"Geocentric Z\",NORTH],AUTHORITY[\"EPSG\",\"4978\"]]";

const WKT1_3068 =
  "PROJCS[\"DHDN / Soldner Berlin\",GEOGCS[\"DHDN\",DATUM[\"Deutsches_Hauptdreiecksnetz\",SPHEROID[\"Bessel 1841\",6377397.155,299.1528128,AUTHORITY[\"EPSG\",\"7004\"]],AUTHORITY[\"EPSG\",\"6314\"]],PRIMEM[\"Greenwich\",0,AUTHORITY[\"EPSG\",\"8901\"]],UNIT[\"degree\",0.0174532925199433,AUTHORITY[\"EPSG\",\"9122\"]],AUTHORITY[\"EPSG\",\"4314\"]],PROJECTION[\"Cassini_Soldner\"],PARAMETER[\"latitude_of_origin\",52.4186482777778],PARAMETER[\"central_meridian\",13.6272036666667],PARAMETER[\"false_easting\",40000],PARAMETER[\"false_northing\",10000],UNIT[\"metre\",1,AUTHORITY[\"EPSG\",\"9001\"]],AUTHORITY[\"EPSG\",\"3068\"]]";
const WKT2_3068 =
  "PROJCRS[\"DHDN / Soldner Berlin\",BASEGEOGCRS[\"DHDN\",DATUM[\"Deutsches Hauptdreiecksnetz\",ELLIPSOID[\"Bessel 1841\",6377397.155,299.1528128,LENGTHUNIT[\"metre\",1]]],PRIMEM[\"Greenwich\",0,ANGLEUNIT[\"degree\",0.0174532925199433]],ID[\"EPSG\",4314]],CONVERSION[\"Soldner Berlin\",METHOD[\"Cassini-Soldner\",ID[\"EPSG\",9806]],PARAMETER[\"Latitude of natural origin\",52.4186482777778,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8801]],PARAMETER[\"Longitude of natural origin\",13.6272036666667,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8802]],PARAMETER[\"False easting\",40000,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8806]],PARAMETER[\"False northing\",10000,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8807]]],CS[Cartesian,2],AXIS[\"northing (x)\",north,ORDER[1],LENGTHUNIT[\"metre\",1]],AXIS[\"easting (y)\",east,ORDER[2],LENGTHUNIT[\"metre\",1]],USAGE[SCOPE[\"Cadastre, engineering survey, topographic mapping (large scale).\"],AREA[\"Germany - Berlin.\"],BBOX[52.33,13.09,52.65,13.76]],ID[\"EPSG\",3068]]";
const WKT1_2314 =
  "PROJCS[\"Trinidad 1903 / Trinidad Grid (ftCla)\",GEOGCS[\"Trinidad 1903\",DATUM[\"Trinidad_1903\",SPHEROID[\"Clarke 1858\",6378293.64520876,294.260676369261,AUTHORITY[\"EPSG\",\"7007\"]],AUTHORITY[\"EPSG\",\"6302\"]],PRIMEM[\"Greenwich\",0,AUTHORITY[\"EPSG\",\"8901\"]],UNIT[\"degree\",0.0174532925199433,AUTHORITY[\"EPSG\",\"9122\"]],AUTHORITY[\"EPSG\",\"4302\"]],PROJECTION[\"Cassini_Soldner\"],PARAMETER[\"latitude_of_origin\",10.4416666666667],PARAMETER[\"central_meridian\",-61.3333333333333],PARAMETER[\"false_easting\",283800],PARAMETER[\"false_northing\",214500],UNIT[\"Clarke's foot\",0.3047972654,AUTHORITY[\"EPSG\",\"9005\"]],AXIS[\"Easting\",EAST],AXIS[\"Northing\",NORTH],AUTHORITY[\"EPSG\",\"2314\"]]";
const WKT2_2314 =
  "PROJCRS[\"Trinidad 1903 / Trinidad Grid (ftCla)\",BASEGEOGCRS[\"Trinidad 1903\",DATUM[\"Trinidad 1903\",ELLIPSOID[\"Clarke 1858\",20926348,294.260676369261,LENGTHUNIT[\"Clarke's foot\",0.3047972654]]],PRIMEM[\"Greenwich\",0,ANGLEUNIT[\"degree\",0.0174532925199433]],ID[\"EPSG\",4302]],CONVERSION[\"Trinidad Grid (Clarke's foot)\",METHOD[\"Cassini-Soldner\",ID[\"EPSG\",9806]],PARAMETER[\"Latitude of natural origin\",10.4416666666667,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8801]],PARAMETER[\"Longitude of natural origin\",-61.3333333333333,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8802]],PARAMETER[\"False easting\",283800,LENGTHUNIT[\"Clarke's foot\",0.3047972654],ID[\"EPSG\",8806]],PARAMETER[\"False northing\",214500,LENGTHUNIT[\"Clarke's foot\",0.3047972654],ID[\"EPSG\",8807]]],CS[Cartesian,2],AXIS[\"(E)\",east,ORDER[1],LENGTHUNIT[\"Clarke's foot\",0.3047972654]],AXIS[\"(N)\",north,ORDER[2],LENGTHUNIT[\"Clarke's foot\",0.3047972654]],USAGE[SCOPE[\"Oil and gas exploration and production.\"],AREA[\"Trinidad and Tobago - Trinidad - onshore and offshore.\"],BBOX[9.83,-62.09,11.51,-60]],ID[\"EPSG\",2314]]";
const WKT1_3395 =
  "PROJCS[\"WGS 84 / World Mercator\",GEOGCS[\"WGS 84\",DATUM[\"WGS_1984\",SPHEROID[\"WGS 84\",6378137,298.257223563,AUTHORITY[\"EPSG\",\"7030\"]],AUTHORITY[\"EPSG\",\"6326\"]],PRIMEM[\"Greenwich\",0,AUTHORITY[\"EPSG\",\"8901\"]],UNIT[\"degree\",0.0174532925199433,AUTHORITY[\"EPSG\",\"9122\"]],AUTHORITY[\"EPSG\",\"4326\"]],PROJECTION[\"Mercator_1SP\"],PARAMETER[\"central_meridian\",0],PARAMETER[\"scale_factor\",1],PARAMETER[\"false_easting\",0],PARAMETER[\"false_northing\",0],UNIT[\"metre\",1,AUTHORITY[\"EPSG\",\"9001\"]],AXIS[\"Easting\",EAST],AXIS[\"Northing\",NORTH],AUTHORITY[\"EPSG\",\"3395\"]]";
const WKT2_3395 =
  "PROJCRS[\"WGS 84 / World Mercator\",BASEGEOGCRS[\"WGS 84\",ENSEMBLE[\"World Geodetic System 1984 ensemble\",MEMBER[\"World Geodetic System 1984 (Transit)\"],MEMBER[\"World Geodetic System 1984 (G730)\"],MEMBER[\"World Geodetic System 1984 (G873)\"],MEMBER[\"World Geodetic System 1984 (G1150)\"],MEMBER[\"World Geodetic System 1984 (G1674)\"],MEMBER[\"World Geodetic System 1984 (G1762)\"],MEMBER[\"World Geodetic System 1984 (G2139)\"],MEMBER[\"World Geodetic System 1984 (G2296)\"],ELLIPSOID[\"WGS 84\",6378137,298.257223563,LENGTHUNIT[\"metre\",1]],ENSEMBLEACCURACY[2.0]],PRIMEM[\"Greenwich\",0,ANGLEUNIT[\"degree\",0.0174532925199433]],ID[\"EPSG\",4326]],CONVERSION[\"World Mercator\",METHOD[\"Mercator (variant A)\",ID[\"EPSG\",9804]],PARAMETER[\"Latitude of natural origin\",0,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8801]],PARAMETER[\"Longitude of natural origin\",0,ANGLEUNIT[\"degree\",0.0174532925199433],ID[\"EPSG\",8802]],PARAMETER[\"Scale factor at natural origin\",1,SCALEUNIT[\"unity\",1],ID[\"EPSG\",8805]],PARAMETER[\"False easting\",0,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8806]],PARAMETER[\"False northing\",0,LENGTHUNIT[\"metre\",1],ID[\"EPSG\",8807]]],CS[Cartesian,2],AXIS[\"(E)\",east,ORDER[1],LENGTHUNIT[\"metre\",1]],AXIS[\"(N)\",north,ORDER[2],LENGTHUNIT[\"metre\",1]],USAGE[SCOPE[\"Very small scale conformal mapping.\"],AREA[\"World between 80\u00b0S and 84\u00b0N.\"],BBOX[-80,-180,84,180]],ID[\"EPSG\",3395]]";

/** id, WKT, EPSG passed beside it, PROJ easting, northing, PROJ convergence (grid north east of true north). */
const PROJ_POINTS: readonly [string, string, number | null, number, number, number][] = [
  ['EPSG:2227 WKT1, US survey feet', WKT1_2227, 2227, 6013000.00, 2113000.00, -1.16243582],
  ['EPSG:2227 WKT2', WKT2_2227, 2227, 6013000.00, 2113000.00, -1.16243582],
  ['EPSG:2227 + NAVD88 height, WKT2 compound', WKT2_2227_NAVD88, 2227, 6013000.00, 2113000.00, -1.16243582],
  ['EPSG:2227 WKT2 with no code beside it', WKT2_2227, null, 6013000.00, 2113000.00, -1.16243582],
  ['NZTM WKT2, northing axis first', WKT2_2193, null, 1905235.65, 5732898.89, -2.18048277],
  ['Stereo70 WKT2, oblique stereographic', WKT2_3844, null, 615115.50, 556654.08, 1.08358615],
  ['CH1903+ / LV95 WKT2, Hotine oblique Mercator', WKT2_2056, null, 2680638.83, 1205835.83, 0.77491828],
  ['LAEA Europe WKT2', WKT2_3035, null, 4679200.55, 2999718.85, 3.85532272],
  ['Australian Albers WKT2', WKT2_3577, null, 762760.05, -3287210.34, -3.58783198],
  // Cassini-Soldner: EPSG:3068 at (13.4, 52.5), EPSG:2314 at (-61.3, 10.6), in Clarke's feet.
  ['DHDN / Soldner Berlin WKT1, Cassini-Soldner', WKT1_3068, null, 24572.46, 19075.73, -0.18025261],
  ['DHDN / Soldner Berlin WKT2, Cassini-Soldner', WKT2_3068, null, 24572.46, 19075.73, -0.18025261],
  ["Trinidad Grid WKT1, Cassini-Soldner in Clarke's feet", WKT1_2314, null, 295768.08, 271956.42, 0.00613171],
  ["Trinidad Grid WKT2, Cassini-Soldner in Clarke's feet", WKT2_2314, null, 295768.08, 271956.42, 0.00613171],
  // Mercator: EPSG:3395 at (10, 50). Grid north is true north on a normal Mercator.
  ['World Mercator WKT1', WKT1_3395, null, 1113194.91, 6413524.59, 0],
  ['World Mercator WKT2', WKT2_3395, null, 1113194.91, 6413524.59, 0],
];

describe('true north read from a WKT agrees with PROJ', () => {
  it('OLV holds no definition for EPSG:2227', () => {
    expect(epsgToProj4(2227)).toBeNull();
    expect(trueNorthFromGridDeg(2227, 6013000, 2113000)).toBeNull();
    expect(hasProjectionFor(2227)).toBe(false);
  });

  it.each(PROJ_POINTS)('%s within 1e-6°', (_id, wkt, epsg, e, n, projConvergence) => {
    expect(hasProjectionFor(epsg, wkt)).toBe(true);
    const deg = trueNorthFromGridDeg(epsg, e, n, wkt)!;
    expect(Math.abs(deg - -projConvergence)).toBeLessThan(1e-6);
  });

  it('a code with a definition here keeps it, whatever WKT rides beside it', () => {
    // EPSG:32612 at PROJ's (-109, 40): E 670725.49, N 4429672.97, convergence 1.28588533.
    expect(trueNorthFromGridDeg(32612, 670725.49, 4429672.97, WKT1_2227)).toBeCloseTo(-1.28588533, 4);
  });

  it('a code defined here as geographic gets none, whatever WKT rides beside it', () => {
    expect(trueNorthFromGridDeg(4326, 6013000, 2113000, WKT1_2227)).toBeNull();
  });
});

describe('a WKT OLV cannot read correctly gets no figure', () => {
  it('refuses a WKT that does not parse, a name, and an empty string', () => {
    expect(trueNorthFromGridDeg(null, 6013000, 2113000, 'PROJCS["broken",GEOGCS[')).toBeNull();
    expect(trueNorthFromGridDeg(2227, 6013000, 2113000, 'PROJCS["broken",GEOGCS[')).toBeNull();
    expect(trueNorthFromGridDeg(null, 500000, 4000000, 'WGS84')).toBeNull();
    expect(trueNorthFromGridDeg(null, 500000, 4000000, '  ')).toBeNull();
    expect(hasProjectionFor(null, 'PROJCS["broken",GEOGCS[')).toBe(false);
  });

  it('refuses a geographic or geocentric WKT', () => {
    expect(trueNorthFromGridDeg(null, -109, 40, WKT1_4326)).toBeNull();
    expect(trueNorthFromGridDeg(null, 1000000, 1000000, WKT1_4978)).toBeNull();
  });

  it('reads polar stereographic with its codes in place (PROJ convergence -30 at E 819391.62, N 1419227.92)', () => {
    expect(Math.abs(trueNorthFromGridDeg(null, 819391.62, 1419227.92, WKT2_3031)! - 30)).toBeLessThan(1e-6);
    expect(Math.abs(trueNorthFromGridDeg(null, 819391.62, 1419227.92, WKT1_3031)! - 30)).toBeLessThan(1e-6);
  });

  it('refuses south and west orientated Krovak, and a south-orientated transverse Mercator', () => {
    expect(hasProjectionFor(null, WKT2_2065)).toBe(false);
    expect(hasProjectionFor(null, WKT1_22275)).toBe(false);
  });
});

describe('the scan-centre convergence reads the WKT', () => {
  it('states the figure for EPSG:2227 with its WKT', () => {
    const c = gridConvergenceAt({ kind: 'projected', epsg: 2227, wkt: WKT1_2227, upIsZ: true, centre: { x: 6013000, y: 2113000 } });
    expect(convergenceSentence(c)).toBe('True north is 1.16° east of grid north at the scan centre.');
  });

  it('says why there is no figure: no WKT, or a WKT OLV cannot read', () => {
    const centre = { x: 6013000, y: 2113000 };
    expect(convergenceSentence(gridConvergenceAt({ kind: 'projected', epsg: 2227, upIsZ: true, centre })))
      .toBe('No grid convergence figure: OLV has no projection definition for EPSG:2227, and the coordinate system has no WKT to read one from.');
    expect(convergenceSentence(gridConvergenceAt({ kind: 'projected', epsg: 2065, wkt: WKT2_2065, upIsZ: true, centre })))
      .toBe('No grid convergence figure: OLV has no projection definition for EPSG:2065 and cannot read the projection from its WKT.');
    expect(convergenceSentence(gridConvergenceAt({ kind: 'projected', epsg: null, wkt: 'PROJCS["broken"', upIsZ: true, centre })))
      .toBe('No grid convergence figure: the coordinate system has no EPSG code, and OLV cannot read the projection from its WKT.');
    expect(gridConvergenceAt({ kind: 'projected', epsg: null, wkt: WKT2_2193, upIsZ: true, centre: null }))
      .toEqual({ kind: 'none', reason: 'no-position', epsg: null });
  });

  it('the scan-centre note follows the WKT when the code stays the same', () => {
    let wkt: string | null = null;
    const src: ScanConvergenceSource = {
      crs: () => ({ kind: 'projected', epsg: null, wkt }),
      sceneOrigin: () => [1905235.65, 5732898.89, 0],
      sceneBounds: () => [-10, -20, 0, 10, 20, 5],
      upIsZ: () => true,
    };
    const note = scanConvergenceNote(src);
    expect(note()).toMatch(/^No grid convergence figure: the coordinate system has no EPSG code or WKT/);
    wkt = WKT2_2193;
    expect(note()).toBe('True north is 2.18° east of grid north at the scan centre.');
    expect(Math.abs((scanConvergence(src) as { trueNorthFromGridDeg: number }).trueNorthFromGridDeg - 2.18048277)).toBeLessThan(1e-6);
  });

  it('a LAS WKT resolved by the CRS service reaches the convergence', () => {
    const svc = new CrsService({ get: () => undefined, set: () => {}, clear: () => {} });
    svc.resolveForScan({ name: 's.las', detected: crsFromWkt(WKT1_2227), source: 'las-vlr' });
    const frame = northFrameOf(svc);
    expect(frame.kind).toBe('projected');
    expect(frame.epsg).toBe(2227);
    expect(frame.wkt).toBe(WKT1_2227);
    const c = scanConvergence({ crs: () => frame, sceneOrigin: () => [6013000, 2113000, 0], sceneBounds: () => [-1, -1, 0, 1, 1, 0], upIsZ: () => true });
    expect(convergenceSentence(c)).toBe('True north is 1.16° east of grid north at the scan centre.');
  });
});

describe('sheets and the relief tile read the WKT', () => {
  const dtm = { cols: 100, rows: 50, cellSizeM: 2, originH1: -100, originH2: -50, horizontalEpsg: 2227, z: [], coverage: [] };
  const bbox = { minX: -10, minY: -10, maxX: 10, maxY: 10 };
  const origin = { x: 6013000, y: 2113000 };

  it('the map sheet true-north arrow', () => {
    expect(sheetTrueNorth(dtm, bbox, origin)).toBeNull();
    expect(Math.abs(sheetTrueNorth(dtm, bbox, origin, 'z', WKT1_2227)!.convergenceDeg - 1.16243582)).toBeLessThan(1e-6);
    expect(Math.abs(styledSheetInputs('light', dtm, bbox, origin, 'z', WKT2_2227).trueNorth!.convergenceDeg - 1.16243582)).toBeLessThan(1e-6);
    expect(sheetTrueNorth(dtm, bbox, origin, 'y', WKT1_2227)).toBeNull();
  });

  it('the relief tile north note', () => {
    expect(reliefNorthNote(dtm, { worldOrigin: origin, sceneUpAxis: 'z', wkt: WKT1_2227 }))
      .toBe('True north is 1.16° east of grid north at the scan centre.');
    expect(reliefNorthNote(dtm, { worldOrigin: origin, sceneUpAxis: 'z' }))
      .toMatch(/OLV has no projection definition for EPSG:2227, and the coordinate system has no WKT/);
  });
});

describe('the measure bearing reads the WKT', () => {
  const UP_Z: Vec3 = [0, 0, 1];
  const NE = { id: 'd1', kind: 'distance', name: 'd', points: [[0, 0, 0], [3, 3.3, 0]] };

  it('the unit frame carries the WKT beside the code, and picks that disagree keep none', () => {
    const svc = new CrsService({ get: () => undefined, set: () => {}, clear: () => {} });
    svc.resolveForScan({ name: 's.las', detected: crsFromWkt(WKT1_2227), source: 'las-vlr' });
    const f = measureUnitFrameOf(svc.context(), svc.current()?.wkt);
    expect(f.projectedEpsg).toBe(2227);
    expect(f.projectedWkt).toBe(WKT1_2227);
    expect(measureUnitFrameOf(svc.context()).projectedWkt).toBeUndefined();
    const base: MeasureUnitFrame = { ...f, up: UP_Z };
    expect(pickedUnitFrame([base, base], true, UP_Z).projectedWkt).toBe(WKT1_2227);
    expect(pickedUnitFrame([base, { ...base, projectedWkt: WKT2_2227 }], true, UP_Z).projectedWkt).toBeUndefined();
  });

  it('a State Plane scan bound as the app binds it reads true north in the panel row', async () => {
    const { MeasureController } = await import('../src/render/measure/MeasureController');
    const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
    const svc = new CrsService({ get: () => undefined, set: () => {}, clear: () => {} });
    const crs = crsFromWkt(WKT1_2227);
    svc.resolveForScan({ name: 's.las', detected: crs, source: 'las-vlr' });
    measure.setContext({ worldUp: UP_Z, origin: [6013000, 2113000, 0] });
    const cloud = { name: 's.las', sourceFormat: 'las', metadata: { crs } } as unknown as PointCloud;
    bindMeasureUnitFrames(measure, { activeId: () => 's', clouds: () => [], cloud: () => cloud, stableIdFor: () => 'layer-s', crs: svc }).onCrsChange();
    measure.loadMeasurements([{ ...NE, closed: false } as unknown as Measurement]);
    expect(measure.getSummaries()[0]!.value).toMatch(/· 042° grid · 041° true · true N 1\.16° E of grid$/);
  });
});
