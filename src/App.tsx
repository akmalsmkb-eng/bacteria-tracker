import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, PointerEvent as ReactPointerEvent } from "react";
import "./App.css";
import JSZip from "jszip";


type GuideOrientation = "vertical" | "horizontal";

type TrackPoint = {
  id: number;
  frame: number;
  time: number;
  xPx: number;
  yPx: number;
};

type BacteriaTrack = {
  id: string;
  name: string;
  points: TrackPoint[];
};

type TrackingRow = TrackPoint & {
  pointNumber: number;
  segmentDistancePx: number | null;
  segmentDistanceUm: number | null;
  segmentTime: number | null;
  segmentVelocityUmPerS: number | null;
  segmentVelocityCmPerS: number | null;
  totalDistancePx: number;
  totalDistanceUm: number;
  totalTime: number;
  averageVelocityUmPerS: number | null;
  averageVelocityCmPerS: number | null;
};

type Project = {
  id: string;
  name: string;
  createdAt: string;
};

type SavedVideoRecord = {
  id: string;
  projectId: string;
  fileName: string;
  savedAt: string;
  videoBlob: Blob;

  sourceVideoSize: {
    width: number;
    height: number;
  };

  fps: number;
  zoom: number;
  rotation: number;
  panX: number;
  panY: number;

  guideGapPx: number;
  guideOrientation: GuideOrientation;
  guideCenterX: number;
  guideCenterY: number;

  tracks: BacteriaTrack[];
  activeTrackId: string | null;
};
type BackupVideoRecord = Omit<SavedVideoRecord, "videoBlob"> & {
  videoDataUrl: string;
  videoType?: string;
};

type ProjectBackupFile = {
  app: "bacteria-movement-tracker";
  version: 1;
  exportedAt: string;
  project: Project;
  videos: BackupVideoRecord[];
};
const COMPOSITION_WIDTH = 1920;
const COMPOSITION_HEIGHT = 1080;
const PRECISION_HOLD_DELAY_MS = 250;
const PRECISION_LENS_SIZE = 220;
const PRECISION_LENS_ZOOM = 5;

const DB_NAME = "bacteria-tracker-db";
const DB_VERSION = 1;
const PROJECT_STORE = "projects";
const VIDEO_STORE = "videos";
const DELETE_PROJECT_PASSWORD = "950922";

function createId() {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function convertUmPerSToMPerS(valueUmPerS: number | null | undefined) {
  if (valueUmPerS === null || valueUmPerS === undefined) return "";
  return (valueUmPerS * 1e-6).toExponential(6);
}

function formatVelocityMPerS(valueUmPerS: number | null | undefined) {
  if (valueUmPerS === null || valueUmPerS === undefined) return "-";
  return `${(valueUmPerS * 1e-6).toExponential(3)} m/s`;
}
function formatAxisVelocity(valueMPerS: number) {
  if (valueMPerS === 0) return "0";
  return valueMPerS.toExponential(1);
}
function sanitizeFileName(value: string) {
  return (
    value
      .replace(/[\\/:*?"<>|]+/g, "_")
      .replace(/\s+/g, "_")
      .trim() || "project"
  );
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);

    reader.readAsDataURL(blob);
  });
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64Data] = dataUrl.split(",");
  const mimeMatch = header.match(/data:(.*?);base64/);
  const mimeType = mimeMatch?.[1] ?? "application/octet-stream";

  const byteCharacters = atob(base64Data);
  const byteArrays: BlobPart[] = [];

  const chunkSize = 512;

  for (let offset = 0; offset < byteCharacters.length; offset += chunkSize) {
    const slice = byteCharacters.slice(offset, offset + chunkSize);

    const byteNumbers = new Array(slice.length);

    for (let index = 0; index < slice.length; index++) {
      byteNumbers[index] = slice.charCodeAt(index);
    }

    byteArrays.push(new Uint8Array(byteNumbers));
  }

  return new Blob(byteArrays, { type: mimeType });
}
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = () => reject(request.error);

    request.onsuccess = () => resolve(request.result);

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(PROJECT_STORE)) {
        db.createObjectStore(PROJECT_STORE, { keyPath: "id" });
      }

      if (!db.objectStoreNames.contains(VIDEO_STORE)) {
        const videoStore = db.createObjectStore(VIDEO_STORE, { keyPath: "id" });
        videoStore.createIndex("projectId", "projectId", { unique: false });
      }
    };
  });
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function getAllProjectsFromDb(): Promise<Project[]> {
  const db = await openDatabase();
  const transaction = db.transaction(PROJECT_STORE, "readonly");
  const store = transaction.objectStore(PROJECT_STORE);
  const projects = await requestToPromise<Project[]>(store.getAll());
  db.close();

  return projects.sort((a, b) => a.name.localeCompare(b.name));
}

async function saveProjectToDb(project: Project) {
  const db = await openDatabase();
  const transaction = db.transaction(PROJECT_STORE, "readwrite");
  const store = transaction.objectStore(PROJECT_STORE);
  await requestToPromise(store.put(project));
  db.close();
}

async function getVideosByProjectFromDb(
  projectId: string
): Promise<SavedVideoRecord[]> {
  const db = await openDatabase();
  const transaction = db.transaction(VIDEO_STORE, "readonly");
  const store = transaction.objectStore(VIDEO_STORE);
  const index = store.index("projectId");

  const videos = await requestToPromise<SavedVideoRecord[]>(
    index.getAll(IDBKeyRange.only(projectId))
  );

  db.close();

  return videos.sort(
    (a, b) => new Date(b.savedAt).getTime() - new Date(a.savedAt).getTime()
  );
}

async function saveVideoToDb(video: SavedVideoRecord) {
  const db = await openDatabase();
  const transaction = db.transaction(VIDEO_STORE, "readwrite");
  const store = transaction.objectStore(VIDEO_STORE);
  await requestToPromise(store.put(video));
  db.close();
}

async function deleteVideoFromDb(videoId: string) {
  const db = await openDatabase();
  const transaction = db.transaction(VIDEO_STORE, "readwrite");
  const store = transaction.objectStore(VIDEO_STORE);
  await requestToPromise(store.delete(videoId));
  db.close();
}
const PROJECT_EXPORT_PIXEL_TO_MICROMETER = 20 / 100; // 100 px = 20 µm

function calculateSegmentVelocitiesMPerS(points: TrackPoint[]) {
  const velocities: number[] = [];

  for (let index = 1; index < points.length; index++) {
    const previousPoint = points[index - 1];
    const currentPoint = points[index];

    const dx = currentPoint.xPx - previousPoint.xPx;
    const dy = currentPoint.yPx - previousPoint.yPx;

    const distancePx = Math.sqrt(dx * dx + dy * dy);
    const distanceUm = distancePx * PROJECT_EXPORT_PIXEL_TO_MICROMETER;

    const timeDifference = currentPoint.time - previousPoint.time;

    if (timeDifference > 0) {
      const velocityUmPerS = distanceUm / timeDifference;
      velocities.push(velocityUmPerS * 1e-6);
    }
  }

  return velocities;
}

function calculateFinalAverageVelocityMPerS(points: TrackPoint[]) {
  if (points.length < 2) return null;

  const firstPoint = points[0];
  const lastPoint = points[points.length - 1];

  const dx = lastPoint.xPx - firstPoint.xPx;
  const dy = lastPoint.yPx - firstPoint.yPx;

  const distancePx = Math.sqrt(dx * dx + dy * dy);
  const distanceUm = distancePx * PROJECT_EXPORT_PIXEL_TO_MICROMETER;

  const timeDifference = lastPoint.time - firstPoint.time;

  if (timeDifference <= 0) return null;

  const velocityUmPerS = distanceUm / timeDifference;
  return velocityUmPerS * 1e-6;
}

function calculateAverage(values: number[]) {
  if (values.length === 0) return null;

  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function calculateStdev(values: number[]) {
  if (values.length < 2) return null;

  const average = calculateAverage(values);
  if (average === null) return null;

  const variance =
    values.reduce((sum, value) => sum + (value - average) ** 2, 0) /
    (values.length - 1);

  return Math.sqrt(variance);
}

function makeExcelHeaderCell(value: string) {
  return {
    value,
    fontWeight: "bold" as const,
    backgroundColor: "#E5E7EB",
    align: "center" as const,
  };
}

function makeExcelTextCell(value: string) {
  return {
    value,
    type: String,
  };
}

function makeExcelNumberCell(value: number | null) {
  if (value === null || Number.isNaN(value)) {
    return {
      value: "",
      type: String,
    };
  }

  return {
    value,
    type: Number,
    format: "0.000E+00",
  };
}

function safeExportFileName(value: string) {
  return (
    value
      .replace(/\./g, "")
      .replace(/[\\/:*?"<>|]+/g, "_")
      .replace(/\s+/g, "_")
      .trim() || "project"
  );
}
function escapeXml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function excelCellToXml(cell: any) {
  if (!cell || cell.value === "" || cell.value === null || cell.value === undefined) {
    return "<Cell/>";
  }

  const value = cell.value;
  const isNumber = typeof value === "number";

  const styleId =
    cell.fontWeight === "bold" ? "Header" : isNumber ? "Number" : "Text";

  return `
    <Cell ss:StyleID="${styleId}">
      <Data ss:Type="${isNumber ? "Number" : "String"}">${escapeXml(String(value))}</Data>
    </Cell>
  `;
}

function excelRowsToXml(rows: any[][]) {
  return rows
    .map((row) => {
      if (row.length === 0) return "<Row/>";
      return `<Row>${row.map(excelCellToXml).join("")}</Row>`;
    })
    .join("");
}

function makeExcelWorkbookXml(sheets: { name: string; rows: any[][] }[]) {
  const worksheets = sheets
    .map(
      (sheet) => `
        <Worksheet ss:Name="${escapeXml(sheet.name)}">
          <Table>
            ${excelRowsToXml(sheet.rows)}
          </Table>
        </Worksheet>
      `
    )
    .join("");

  return `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook
  xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:html="http://www.w3.org/TR/REC-html40">

  <Styles>
    <Style ss:ID="Header">
      <Font ss:Bold="1"/>
      <Interior ss:Color="#E5E7EB" ss:Pattern="Solid"/>
      <Alignment ss:Horizontal="Center"/>
    </Style>

    <Style ss:ID="Number">
      <NumberFormat ss:Format="0.000E+00"/>
    </Style>

    <Style ss:ID="Text"/>
  </Styles>

  ${worksheets}
</Workbook>`;
}

function App() {

  const [aiExportProgress, setAiExportProgress] = useState<number | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const backupInputRef = useRef<HTMLInputElement | null>(null);

  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [newProjectName, setNewProjectName] = useState<string>("E. coli");
  const [savedVideos, setSavedVideos] = useState<SavedVideoRecord[]>([]);

  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [currentVideoBlob, setCurrentVideoBlob] = useState<Blob | null>(null);
  const [currentSavedVideoId, setCurrentSavedVideoId] = useState<string | null>(
    null
  );

  const [fileName, setFileName] = useState<string>("");

  const [fps, setFps] = useState<number>(25);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);

  const [sourceVideoSize, setSourceVideoSize] = useState({
    width: 0,
    height: 0,
  });

  const [zoom, setZoom] = useState<number>(1);
  const [rotation, setRotation] = useState<number>(0);
  const [panX, setPanX] = useState<number>(0);
  const [panY, setPanY] = useState<number>(0);

  const [guideGapPx, setGuideGapPx] = useState<number>(100);
  const [guideOrientation, setGuideOrientation] =
    useState<GuideOrientation>("vertical");

  const [guideCenterX, setGuideCenterX] = useState<number>(
    COMPOSITION_WIDTH / 2
  );
  const [guideCenterY, setGuideCenterY] = useState<number>(
    COMPOSITION_HEIGHT / 2
  );

  const [trackingEnabled, setTrackingEnabled] = useState<boolean>(false);
  const [tracks, setTracks] = useState<BacteriaTrack[]>([]);
  const [activeTrackId, setActiveTrackId] = useState<string | null>(null);

  const [precisionMode, setPrecisionMode] = useState(false);
  const [precisionPoint, setPrecisionPoint] = useState<{
    xPx: number;
    yPx: number;
  } | null>(null);

  const precisionCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const precisionTimerRef = useRef<number | null>(null);
  const precisionActiveRef = useRef(false);
  const pointerStartRef = useRef<{ xPx: number; yPx: number } | null>(null);

  const [saveStatus, setSaveStatus] = useState<string>("");

  const activeTrack =
    tracks.find((track) => track.id === activeTrackId) ?? null;

  const selectedProject =
    projects.find((project) => project.id === selectedProjectId) ?? null;

  const safeGuideGapPx =
    Number.isFinite(guideGapPx) && guideGapPx > 0 ? guideGapPx : 100;

  const umPerPx = 20 / safeGuideGapPx;



  async function exportProjectExcel() {
  console.log("Export Project Excel clicked");

  if (!selectedProjectId) {
    setSaveStatus("Select a project first.");
    return;
  }

  if (savedVideos.length === 0) {
    setSaveStatus("No saved videos in this project to export.");
    return;
  }

  const maxBacteriaCount = Math.max(
    ...savedVideos.map((video) => video.tracks.length),
    1
  );

  const bacteriaHeaders = Array.from(
    { length: maxBacteriaCount },
    (_, index) => String(index + 1)
  );

  const averageVelocityRows: any[][] = [
    [
      makeExcelHeaderCell("video"),
      ...bacteriaHeaders.map((header) => makeExcelHeaderCell(header)),
      makeExcelHeaderCell("average"),
      makeExcelHeaderCell("stdev"),
    ],
  ];

  savedVideos.forEach((video) => {
    const velocityValues = video.tracks.map((track) =>
      calculateFinalAverageVelocityMPerS(track.points)
    );

    const validVelocityValues = velocityValues.filter(
      (value): value is number => value !== null
    );

    averageVelocityRows.push([
      makeExcelTextCell(video.fileName),
      ...Array.from({ length: maxBacteriaCount }, (_, index) =>
        makeExcelNumberCell(velocityValues[index] ?? null)
      ),
      makeExcelNumberCell(calculateAverage(validVelocityValues)),
      makeExcelNumberCell(calculateStdev(validVelocityValues)),
    ]);
  });

  const segmentVelocityRows: any[][] = [];

  savedVideos.forEach((video) => {
    const segmentVelocityByTrack = video.tracks.map((track) =>
      calculateSegmentVelocitiesMPerS(track.points)
    );

    const maxSegmentCount = Math.max(
      ...segmentVelocityByTrack.map((velocities) => velocities.length),
      0
    );

    segmentVelocityRows.push([
      makeExcelHeaderCell("video"),
      ...bacteriaHeaders.map((header) => makeExcelHeaderCell(header)),
      makeExcelHeaderCell("average"),
      makeExcelHeaderCell("stdev"),
    ]);

    for (let segmentIndex = 0; segmentIndex < maxSegmentCount; segmentIndex++) {
      const segmentValues = Array.from(
        { length: maxBacteriaCount },
        (_, bacteriaIndex) =>
          segmentVelocityByTrack[bacteriaIndex]?.[segmentIndex] ?? null
      );

      const validSegmentValues = segmentValues.filter(
        (value): value is number => value !== null
      );

      segmentVelocityRows.push([
        makeExcelTextCell(video.fileName),
        ...segmentValues.map((value) => makeExcelNumberCell(value)),
        makeExcelNumberCell(calculateAverage(validSegmentValues)),
        makeExcelNumberCell(calculateStdev(validSegmentValues)),
      ]);
    }

    segmentVelocityRows.push([]);
  });

  const projectName =
    projects.find((project) => project.id === selectedProjectId)?.name ??
    "project";

  const fileName = `${safeExportFileName(
    projectName
  )}_project_velocity_summary.xlsx`;

const workbookXml = makeExcelWorkbookXml([
  {
    name: "Average Velocity",
    rows: averageVelocityRows,
  },
  {
    name: "Segment Velocity",
    rows: segmentVelocityRows,
  },
]);

const excelBlob = new Blob([workbookXml], {
  type: "application/vnd.ms-excel;charset=utf-8;",
});

const xlsFileName = fileName.replace(/\.xlsx$/i, ".xls");

const url = URL.createObjectURL(excelBlob);

const link = document.createElement("a");
link.href = url;
link.download = xlsFileName;
document.body.appendChild(link);
link.click();
document.body.removeChild(link);

URL.revokeObjectURL(url);

setSaveStatus(`Project Excel exported: ${xlsFileName}`);
}

function seekVideoToTime(video: HTMLVideoElement, time: number) {
  return new Promise<void>((resolve) => {
    const targetTime = Math.min(Math.max(time, 0), video.duration || time);

    if (Math.abs(video.currentTime - targetTime) < 0.001) {
      resolve();
      return;
    }

    const timeoutId = window.setTimeout(() => {
      video.removeEventListener("seeked", handleSeeked);
      resolve();
    }, 1000);

    const handleSeeked = () => {
      window.clearTimeout(timeoutId);
      video.removeEventListener("seeked", handleSeeked);
      resolve();
    };

    video.addEventListener("seeked", handleSeeked);
    video.currentTime = targetTime;
  });
}

function safeDatasetFileName(value: string) {
  return (
    value
      .replace(/\./g, "")
      .replace(/[\\/:*?"<>|]+/g, "_")
      .replace(/\s+/g, "_")
      .trim() || "training_dataset"
  );
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);

  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  URL.revokeObjectURL(url);
}

async function exportCurrentVideoTrainingDataset() {
  console.log("AI dataset export started");
  setSaveStatus("AI dataset export started...");

  const video = videoRef.current;

  if (!video) {
    setSaveStatus("No video loaded.");
    return;
  }

  if (tracks.length === 0) {
    setSaveStatus("No tracking points to export.");
    return;
  }

  const allPoints = tracks.flatMap((track, trackIndex) =>
    track.points.map((point, pointIndex) => ({
      track,
      trackNumber: trackIndex + 1,
      point,
      pointNumber: pointIndex + 1,
    }))
  );

  if (allPoints.length === 0) {
    setSaveStatus("No tracking points to export.");
    return;
  }

  const nativeWidth = video.videoWidth;
  const nativeHeight = video.videoHeight;

  if (!nativeWidth || !nativeHeight) {
    setSaveStatus("Native video size is not ready.");
    return;
  }

  const zip = new JSZip();
  const bacteriaFolder = zip.folder("bacteria");

  if (!bacteriaFolder) {
    setSaveStatus("Could not create bacteria folder.");
    return;
  }

  const cropCanvas = document.createElement("canvas");
  const cropContext = cropCanvas.getContext("2d");

  const frameCanvas = document.createElement("canvas");
  const frameContext = frameCanvas.getContext("2d");

  if (!cropContext || !frameContext) {
    setSaveStatus("Could not create export canvas.");
    return;
  }

  const cropSize = 64;

  cropCanvas.width = cropSize;
  cropCanvas.height = cropSize;

  frameCanvas.width = nativeWidth;
  frameCanvas.height = nativeHeight;

  const labelRows = [
    [
      "file_name",
      "label",
      "video_name",
      "track_id",
      "track_number",
      "point_number",
      "frame",
      "time",
      "xPx",
      "yPx",
      "native_x",
      "native_y",
      "crop_size",
    ],
  ];

  const videoName =
  savedVideos.find((savedVideo) => savedVideo.id === currentSavedVideoId)?.fileName ||
  "current_video";

  for (const item of allPoints) {
    const point = item.point;

    await seekVideoToTime(video, point.time);

    frameContext.drawImage(video, 0, 0, nativeWidth, nativeHeight);

        const nativeX = (point.xPx * nativeWidth) / 1920;
        const nativeY = (point.yPx * nativeHeight) / 1080;

        const sourceX = Math.round(nativeX - cropSize / 2);
        const sourceY = Math.round(nativeY - cropSize / 2);

    cropContext.clearRect(0, 0, cropSize, cropSize);

    cropContext.drawImage(
      frameCanvas,
      sourceX,
      sourceY,
      cropSize,
      cropSize,
      0,
      0,
      cropSize,
      cropSize
    );

    const frameNumber = point.frame ?? Math.round(point.time * 25);

    const fileName = `bacteria_${safeDatasetFileName(
      videoName
    )}_track_${item.trackNumber}_point_${item.pointNumber}_frame_${frameNumber}.png`;

    const blob = await new Promise<Blob | null>((resolve) => {
      cropCanvas.toBlob((result) => resolve(result), "image/png");
    });

    if (blob) {
      bacteriaFolder.file(fileName, blob);

      labelRows.push([
        `bacteria/${fileName}`,
        "bacteria",
        videoName,
        String(item.track.id),
        String(item.trackNumber),
        String(item.pointNumber),
        String(frameNumber),
        String(point.time),
        String(point.xPx),
        String(point.yPx),
        String(nativeX),
        String(nativeY),
        String(cropSize),
      ]);
    }
  }

  const labelsCsv = labelRows
    .map((row) =>
      row
        .map((cell) => `"${String(cell).replace(/"/g, '""')}"`)
        .join(",")
    )
    .join("\n");

  zip.file("labels.csv", labelsCsv);

  const zipBlob = await zip.generateAsync({ type: "blob" });

  const zipFileName = `${safeDatasetFileName(videoName)}_training_dataset.zip`;

  downloadBlob(zipBlob, zipFileName);

  setSaveStatus(`Training dataset exported with 5 test crops: ${zipFileName}`);
}

  async function refreshProjects() {
    const loadedProjects = await getAllProjectsFromDb();
    setProjects(loadedProjects);

    if (!selectedProjectId && loadedProjects.length > 0) {
      setSelectedProjectId(loadedProjects[0].id);
    }
  }

  function createVideoFromBlob(videoBlob: Blob) {
  return new Promise<{
    video: HTMLVideoElement;
    objectUrl: string;
  }>((resolve, reject) => {
    const objectUrl = URL.createObjectURL(videoBlob);
    const video = document.createElement("video");

    video.preload = "auto";
    video.muted = true;
    video.src = objectUrl;

    video.onloadedmetadata = () => {
      resolve({ video, objectUrl });
    };

    video.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Could not load saved video."));
    };
  });
}

async function exportProjectTrainingDataset() {
  if (!selectedProjectId) {
    setSaveStatus("Select a project first.");
    return;
  }

  if (savedVideos.length === 0) {
    setSaveStatus("No saved videos in this project.");
    return;
  }

  try {
    setSaveStatus("Exporting project AI training dataset...");

    const selectedProject = projects.find(
      (project) => project.id === selectedProjectId
    );

    const projectName = selectedProject?.name ?? "project";

    const zip = new JSZip();
    const bacteriaFolder = zip.folder("bacteria");

    if (!bacteriaFolder) {
      setSaveStatus("Could not create bacteria folder.");
      return;
    }

    const cropCanvas = document.createElement("canvas");
    const cropContext = cropCanvas.getContext("2d");

    const frameCanvas = document.createElement("canvas");
    const frameContext = frameCanvas.getContext("2d");

    if (!cropContext || !frameContext) {
      setSaveStatus("Could not create export canvas.");
      return;
    }

    const cropSize = 64;

    cropCanvas.width = cropSize;
    cropCanvas.height = cropSize;

    const labelRows = [
      [
        "file_name",
        "label",
        "project_name",
        "video_name",
        "video_id",
        "track_id",
        "track_number",
        "point_number",
        "frame",
        "time",
        "xPx",
        "yPx",
        "native_x",
        "native_y",
        "crop_size",
      ],
    ];

    let exportedCropCount = 0;

    const totalPointCount = savedVideos.reduce((videoTotal, savedVideo) => {
  return (
    videoTotal +
    savedVideo.tracks.reduce((trackTotal, track) => {
      return trackTotal + track.points.length;
    }, 0)
  );
}, 0);

let processedPointCount = 0;

setAiExportProgress(0);

    for (const savedVideo of savedVideos) {
      if (savedVideo.tracks.length === 0) {
        continue;
      }

      const { video, objectUrl } = await createVideoFromBlob(savedVideo.videoBlob);

      const nativeWidth = video.videoWidth || savedVideo.sourceVideoSize.width;
      const nativeHeight = video.videoHeight || savedVideo.sourceVideoSize.height;

      if (!nativeWidth || !nativeHeight) {
        URL.revokeObjectURL(objectUrl);
        continue;
      }

      frameCanvas.width = nativeWidth;
      frameCanvas.height = nativeHeight;

      const safeVideoName = safeDatasetFileName(savedVideo.fileName);
      const videoFolder = bacteriaFolder.folder(safeVideoName);

      if (!videoFolder) {
        URL.revokeObjectURL(objectUrl);
        continue;
      }

      for (let trackIndex = 0; trackIndex < savedVideo.tracks.length; trackIndex++) {
        const track = savedVideo.tracks[trackIndex];

        for (let pointIndex = 0; pointIndex < track.points.length; pointIndex++) {
          const point = track.points[pointIndex];

          processedPointCount++;

          const progressPercent = Math.round(
          (processedPointCount / totalPointCount) * 100
          );

          setAiExportProgress(progressPercent);

          await new Promise((resolve) => setTimeout(resolve, 0));

          await seekVideoToTime(video, point.time);

          frameContext.drawImage(video, 0, 0, nativeWidth, nativeHeight);

          const nativeX = (point.xPx * nativeWidth) / 1920;
          const nativeY = (point.yPx * nativeHeight) / 1080;

          const sourceX = Math.round(nativeX - cropSize / 2);
          const sourceY = Math.round(nativeY - cropSize / 2);

          cropContext.clearRect(0, 0, cropSize, cropSize);

          cropContext.drawImage(
            frameCanvas,
            sourceX,
            sourceY,
            cropSize,
            cropSize,
            0,
            0,
            cropSize,
            cropSize
          );

          const frameNumber =
            point.frame ?? Math.round(point.time * savedVideo.fps);

          const fileName = `bacteria_${safeVideoName}_track_${
            trackIndex + 1
          }_point_${pointIndex + 1}_frame_${frameNumber}.png`;

          const blob = await new Promise<Blob | null>((resolve) => {
            cropCanvas.toBlob((result) => resolve(result), "image/png");
          });

          if (!blob) {
            continue;
          }

          videoFolder.file(fileName, blob);

          labelRows.push([
            `bacteria/${safeVideoName}/${fileName}`,
            "bacteria",
            projectName,
            savedVideo.fileName,
            savedVideo.id,
            track.id,
            String(trackIndex + 1),
            String(pointIndex + 1),
            String(frameNumber),
            String(point.time),
            String(point.xPx),
            String(point.yPx),
            String(nativeX),
            String(nativeY),
            String(cropSize),
          ]);

          exportedCropCount++;
        }
      }

      URL.revokeObjectURL(objectUrl);
    }

    if (exportedCropCount === 0) {
      setSaveStatus("No tracking points found in this project.");
      return;
    }

    const labelsCsv = labelRows
      .map((row) =>
        row
          .map((cell) => `"${String(cell).replace(/"/g, '""')}"`)
          .join(",")
      )
      .join("\n");

    zip.file("labels.csv", labelsCsv);

    const zipBlob = await zip.generateAsync({ type: "blob" });

    const zipFileName = `${safeDatasetFileName(
      projectName
    )}_project_training_dataset.zip`;

    downloadBlob(zipBlob, zipFileName);

    setAiExportProgress(null);

    setSaveStatus(
      `Project AI training dataset exported: ${zipFileName} (${exportedCropCount} crops)`
    );
  } catch (error) {
    console.error("Project AI dataset export failed:", error);
    setAiExportProgress(null);
    setSaveStatus("Project AI dataset export failed. Check browser console.");
  }
}

  async function refreshSavedVideos(projectId: string) {
    if (!projectId) {
      setSavedVideos([]);
      return;
    }

    const loadedVideos = await getVideosByProjectFromDb(projectId);
    setSavedVideos(loadedVideos);
  }

  useEffect(() => {
    refreshProjects();
  }, []);

  useEffect(() => {
    refreshSavedVideos(selectedProjectId);
  }, [selectedProjectId]);

  async function createProject() {
    const trimmedName = newProjectName.trim();

    if (!trimmedName) return;

    const newProject: Project = {
      id: createId(),
      name: trimmedName,
      createdAt: new Date().toISOString(),
    };

    await saveProjectToDb(newProject);

    setProjects((previousProjects) =>
      [...previousProjects, newProject].sort((a, b) =>
        a.name.localeCompare(b.name)
      )
    );

    setSelectedProjectId(newProject.id);
    setNewProjectName("");
    setSaveStatus(`Created project: ${newProject.name}`);
  }

  async function deleteSelectedProject() {
  if (!selectedProjectId) {
    setSaveStatus("Select a project first.");
    return;
  }

  const projectToDelete = projects.find(
    (project) => project.id === selectedProjectId
  );

  if (!projectToDelete) {
    setSaveStatus("Selected project was not found.");
    return;
  }

  const typedPassword = window.prompt(
  `Enter the 6-digit delete password to delete project:\n\n${projectToDelete.name}`
);

if (typedPassword !== DELETE_PROJECT_PASSWORD) {
  setSaveStatus("Wrong password. Project delete cancelled.");
  return;
}

  try {
    const projectIdToDelete = selectedProjectId;
    const projectNameToDelete = projectToDelete.name;

    // Delete all saved videos currently loaded under this project.
    for (const video of savedVideos) {
      await deleteVideoFromDb(video.id);
    }

    // Delete the project record itself.
    const db = await openDatabase();
    const transaction = db.transaction(PROJECT_STORE, "readwrite");
    const store = transaction.objectStore(PROJECT_STORE);

    await requestToPromise(store.delete(projectIdToDelete));

    db.close();

    setSelectedProjectId("");
    setSavedVideos([]);
    setCurrentSavedVideoId(null);
    setTracks([]);
    setActiveTrackId(null);

    await refreshProjects();

    setSaveStatus(`Deleted project: ${projectNameToDelete}`);
  } catch (error) {
    console.error(error);
    setSaveStatus("Could not delete project. Check browser console.");
  }
}

  function createInitialTrack(): BacteriaTrack {
    return {
      id: createId(),
      name: "Bacteria 1",
      points: [],
    };
  }

  function handleVideoUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];

    if (!file) return;

    if (videoUrl) {
      URL.revokeObjectURL(videoUrl);
    }

    const url = URL.createObjectURL(file);
    const firstTrack = createInitialTrack();

    setVideoUrl(url);
    setCurrentVideoBlob(file);
    setCurrentSavedVideoId(null);

    setFileName(file.name);
    setCurrentTime(0);
    setIsPlaying(false);

    setZoom(1);
    setRotation(0);
    setPanX(0);
    setPanY(0);

    setGuideGapPx(100);
    setGuideCenterX(COMPOSITION_WIDTH / 2);
    setGuideCenterY(COMPOSITION_HEIGHT / 2);

    setTrackingEnabled(false);
    setTracks([firstTrack]);
    setActiveTrackId(firstTrack.id);

    setSaveStatus("New video loaded. Track it, then save it to the library.");
  }

  function handleLoadedMetadata() {
    if (!videoRef.current) return;

    setSourceVideoSize({
      width: videoRef.current.videoWidth,
      height: videoRef.current.videoHeight,
    });
  }

  function handleTimeUpdate() {
    if (!videoRef.current) return;
    setCurrentTime(videoRef.current.currentTime);
  }

  function togglePlayPause() {
    if (!videoRef.current) return;

    if (videoRef.current.paused) {
      videoRef.current.play();
      setIsPlaying(true);
    } else {
      videoRef.current.pause();
      setIsPlaying(false);
    }
  }

  function goBackOneFrame() {
    if (!videoRef.current) return;

    videoRef.current.pause();
    setIsPlaying(false);

    const newTime = Math.max(0, videoRef.current.currentTime - 1 / fps);
    videoRef.current.currentTime = newTime;
    setCurrentTime(newTime);
  }

  function goForwardOneFrame() {
    if (!videoRef.current) return;

    videoRef.current.pause();
    setIsPlaying(false);

    const newTime = videoRef.current.currentTime + 1 / fps;
    videoRef.current.currentTime = newTime;
    setCurrentTime(newTime);
  }

  function resetVideoAlignment() {
    setZoom(1);
    setRotation(0);
    setPanX(0);
    setPanY(0);
  }

  function resetGuides() {
    setGuideGapPx(100);
    setGuideCenterX(COMPOSITION_WIDTH / 2);
    setGuideCenterY(COMPOSITION_HEIGHT / 2);
  }

  useEffect(() => {
    function isTypingField(target: EventTarget | null) {
      const element = target as HTMLElement | null;
      if (!element) return false;

      const tagName = element.tagName.toLowerCase();

      if (tagName === "textarea") return true;
      if (tagName === "select") return true;
      if (element.isContentEditable) return true;

      if (tagName === "input") {
        const input = element as HTMLInputElement;
        return input.type !== "range";
      }

      return false;
    }

    function handleKeyboardShortcut(event: KeyboardEvent) {
      if (isTypingField(event.target)) return;

      if (event.code === "Space") {
        event.preventDefault();
        togglePlayPause();
        return;
      }

      if (event.key.toLowerCase() === "d") {
        event.preventDefault();
        goForwardOneFrame();
        return;
      }

      if (event.key.toLowerCase() === "a") {
        event.preventDefault();
        goBackOneFrame();
        return;
      }
    }

    document.addEventListener("keydown", handleKeyboardShortcut, true);

    return () => {
      document.removeEventListener("keydown", handleKeyboardShortcut, true);
    };
  }, [fps, videoUrl]);

  function createNewBacteriaTrack() {
    const newTrackNumber = tracks.length + 1;
    const newTrackId = createId();

    const newTrack: BacteriaTrack = {
      id: newTrackId,
      name: `Bacteria ${newTrackNumber}`,
      points: [],
    };

    setTracks((previousTracks) => [...previousTracks, newTrack]);
    setActiveTrackId(newTrackId);
    setSaveStatus("Unsaved tracking changes. Press Save / update current video.");
  }

  function renameActiveTrack(newName: string) {
    if (!activeTrackId) return;

    setTracks((previousTracks) =>
      previousTracks.map((track) =>
        track.id === activeTrackId ? { ...track, name: newName } : track
      )
    );

    setSaveStatus("Unsaved tracking changes. Press Save / update current video.");
  }

  function addTrackingPoint(xPx: number, yPx: number) {
    if (!trackingEnabled) return;
    if (!videoRef.current) return;
    if (!activeTrackId) return;

    videoRef.current.pause();
    setIsPlaying(false);

    const time = videoRef.current.currentTime;
    const frame = Math.round(time * fps);

    const newPoint: TrackPoint = {
      id: Date.now(),
      frame,
      time,
      xPx,
      yPx,
    };

    setTracks((previousTracks) =>
      previousTracks.map((track) =>
        track.id === activeTrackId
          ? { ...track, points: [...track.points, newPoint] }
          : track
      )
    );

    setSaveStatus("Unsaved tracking changes. Press Save / update current video.");
  }

  function clearPrecisionTimer() {
    if (precisionTimerRef.current !== null) {
      window.clearTimeout(precisionTimerRef.current);
      precisionTimerRef.current = null;
    }
  }

  function getTrackingPointerPosition(
    event: ReactPointerEvent<HTMLDivElement>
  ) {
    const rect = event.currentTarget.getBoundingClientRect();

    const xPx = Math.min(
      COMPOSITION_WIDTH,
      Math.max(0, event.clientX - rect.left)
    );
    const yPx = Math.min(
      COMPOSITION_HEIGHT,
      Math.max(0, event.clientY - rect.top)
    );

    return { xPx, yPx };
  }

  function drawPrecisionMagnifier(xPx: number, yPx: number) {
    const canvas = precisionCanvasRef.current;
    const video = videoRef.current;

    if (!canvas || !video || !video.videoWidth || !video.videoHeight) return;

    const deviceScale = window.devicePixelRatio || 1;
    const canvasPixelSize = Math.round(PRECISION_LENS_SIZE * deviceScale);

    if (canvas.width !== canvasPixelSize || canvas.height !== canvasPixelSize) {
      canvas.width = canvasPixelSize;
      canvas.height = canvasPixelSize;
    }

    const context = canvas.getContext("2d");
    if (!context) return;

    context.setTransform(deviceScale, 0, 0, deviceScale, 0, 0);
    context.clearRect(0, 0, PRECISION_LENS_SIZE, PRECISION_LENS_SIZE);

    const lensCenter = PRECISION_LENS_SIZE / 2;
    const compositionCenterX = COMPOSITION_WIDTH / 2;
    const compositionCenterY = COMPOSITION_HEIGHT / 2;

    const containScale = Math.min(
      COMPOSITION_WIDTH / video.videoWidth,
      COMPOSITION_HEIGHT / video.videoHeight
    );

    const videoDrawWidth = video.videoWidth * containScale;
    const videoDrawHeight = video.videoHeight * containScale;
    const videoDrawX = (COMPOSITION_WIDTH - videoDrawWidth) / 2;
    const videoDrawY = (COMPOSITION_HEIGHT - videoDrawHeight) / 2;

    context.save();
    context.beginPath();
    context.arc(lensCenter, lensCenter, lensCenter - 4, 0, Math.PI * 2);
    context.clip();

    context.translate(
      lensCenter - xPx * PRECISION_LENS_ZOOM,
      lensCenter - yPx * PRECISION_LENS_ZOOM
    );
    context.scale(PRECISION_LENS_ZOOM, PRECISION_LENS_ZOOM);

    context.translate(
      compositionCenterX + panX,
      compositionCenterY + panY
    );
    context.rotate((rotation * Math.PI) / 180);
    context.scale(zoom, zoom);
    context.translate(-compositionCenterX, -compositionCenterY);

    context.drawImage(
      video,
      videoDrawX,
      videoDrawY,
      videoDrawWidth,
      videoDrawHeight
    );

    context.restore();

    context.strokeStyle = "rgba(255, 255, 255, 0.95)";
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(lensCenter - 18, lensCenter);
    context.lineTo(lensCenter + 18, lensCenter);
    context.moveTo(lensCenter, lensCenter - 18);
    context.lineTo(lensCenter, lensCenter + 18);
    context.stroke();

    context.fillStyle = "rgba(250, 204, 21, 0.95)";
    context.beginPath();
    context.arc(lensCenter, lensCenter, 2.5, 0, Math.PI * 2);
    context.fill();
  }

  function resetPrecisionInteraction() {
    clearPrecisionTimer();
    precisionActiveRef.current = false;
    pointerStartRef.current = null;
    setPrecisionMode(false);
    setPrecisionPoint(null);
  }

  function handleTrackingPointerDown(
    event: ReactPointerEvent<HTMLDivElement>
  ) {
    if (!trackingEnabled) return;
    if (!videoRef.current) return;
    if (!activeTrackId) return;

    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);

    videoRef.current.pause();
    setIsPlaying(false);

    const position = getTrackingPointerPosition(event);

    pointerStartRef.current = position;
    precisionActiveRef.current = false;
    setPrecisionPoint(position);

    clearPrecisionTimer();

    precisionTimerRef.current = window.setTimeout(() => {
      precisionActiveRef.current = true;
      setPrecisionMode(true);
      setPrecisionPoint(position);

      window.requestAnimationFrame(() => {
        drawPrecisionMagnifier(position.xPx, position.yPx);
      });
    }, PRECISION_HOLD_DELAY_MS);
  }

  function handleTrackingPointerMove(
    event: ReactPointerEvent<HTMLDivElement>
  ) {
    if (!pointerStartRef.current || !precisionActiveRef.current) return;

    event.preventDefault();

    const position = getTrackingPointerPosition(event);
    setPrecisionPoint(position);
    drawPrecisionMagnifier(position.xPx, position.yPx);
  }

  function handleTrackingPointerUp(
    event: ReactPointerEvent<HTMLDivElement>
  ) {
    if (!pointerStartRef.current) return;

    event.preventDefault();
    clearPrecisionTimer();

    const releasePosition = getTrackingPointerPosition(event);
    const finalPosition = precisionActiveRef.current
      ? releasePosition
      : pointerStartRef.current;

    addTrackingPoint(finalPosition.xPx, finalPosition.yPx);

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    resetPrecisionInteraction();
  }

  function handleTrackingPointerCancel(
    event: ReactPointerEvent<HTMLDivElement>
  ) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    resetPrecisionInteraction();
  }

  function undoLastPoint() {
    if (!activeTrackId) return;

    setTracks((previousTracks) =>
      previousTracks.map((track) =>
        track.id === activeTrackId
          ? { ...track, points: track.points.slice(0, -1) }
          : track
      )
    );

    setSaveStatus("Unsaved tracking changes. Press Save / update current video.");
  }

  function clearActiveTrackPoints() {
    if (!activeTrackId) return;

    setTracks((previousTracks) =>
      previousTracks.map((track) =>
        track.id === activeTrackId ? { ...track, points: [] } : track
      )
    );

    setSaveStatus("Unsaved tracking changes. Press Save / update current video.");
  }

  function deleteActiveTrack() {
    if (!activeTrackId) return;
    if (tracks.length <= 1) return;

    const remainingTracks = tracks.filter((track) => track.id !== activeTrackId);

    setTracks(remainingTracks);
    setActiveTrackId(remainingTracks[0]?.id ?? null);

    setSaveStatus("Unsaved tracking changes. Press Save / update current video.");
  }

  function calculateTrackingRows(points: TrackPoint[]): TrackingRow[] {
    if (points.length === 0) return [];

    const firstPoint = points[0];

    return points.map((point, index) => {
      const previousPoint = points[index - 1];

      let segmentDistancePx: number | null = null;
      let segmentDistanceUm: number | null = null;
      let segmentTime: number | null = null;
      let segmentVelocityUmPerS: number | null = null;
      let segmentVelocityCmPerS: number | null = null;

      if (previousPoint) {
        const dx = point.xPx - previousPoint.xPx;
        const dy = point.yPx - previousPoint.yPx;

        segmentDistancePx = Math.sqrt(dx * dx + dy * dy);
        segmentDistanceUm = segmentDistancePx * umPerPx;
        segmentTime = point.time - previousPoint.time;

        if (segmentTime > 0) {
          segmentVelocityUmPerS = segmentDistanceUm / segmentTime;
          segmentVelocityCmPerS = segmentVelocityUmPerS * 0.0001;
        }
      }

      const totalDx = point.xPx - firstPoint.xPx;
      const totalDy = point.yPx - firstPoint.yPx;
      const totalDistancePx = Math.sqrt(totalDx * totalDx + totalDy * totalDy);
      const totalDistanceUm = totalDistancePx * umPerPx;
      const totalTime = point.time - firstPoint.time;

      let averageVelocityUmPerS: number | null = null;
      let averageVelocityCmPerS: number | null = null;

      if (totalTime > 0) {
        averageVelocityUmPerS = totalDistanceUm / totalTime;
        averageVelocityCmPerS = averageVelocityUmPerS * 0.0001;
      }

      return {
        ...point,
        pointNumber: index + 1,
        segmentDistancePx,
        segmentDistanceUm,
        segmentTime,
        segmentVelocityUmPerS,
        segmentVelocityCmPerS,
        totalDistancePx,
        totalDistanceUm,
        totalTime,
        averageVelocityUmPerS,
        averageVelocityCmPerS,
      };
    });
  }

  async function saveCurrentVideoToLibrary() {
    if (!selectedProjectId) {
      setSaveStatus("Create or select a project first.");
      return;
    }

    if (!currentVideoBlob || !videoUrl) {
      setSaveStatus("Upload a video first.");
      return;
    }

    const videoId = currentSavedVideoId ?? createId();

    const record: SavedVideoRecord = {
      id: videoId,
      projectId: selectedProjectId,
      fileName,
      savedAt: new Date().toISOString(),
      videoBlob: currentVideoBlob,

      sourceVideoSize,
      fps,
      zoom,
      rotation,
      panX,
      panY,

      guideGapPx: safeGuideGapPx,
      guideOrientation,
      guideCenterX,
      guideCenterY,

      tracks,
      activeTrackId,
    };

    await saveVideoToDb(record);

    setCurrentSavedVideoId(videoId);
    await refreshSavedVideos(selectedProjectId);

    setSaveStatus(`Saved: ${fileName}`);
  }

  function loadSavedVideo(record: SavedVideoRecord) {
    if (videoUrl) {
      URL.revokeObjectURL(videoUrl);
    }

    const url = URL.createObjectURL(record.videoBlob);

    setVideoUrl(url);
    setCurrentVideoBlob(record.videoBlob);
    setCurrentSavedVideoId(record.id);

    setFileName(record.fileName);
    setCurrentTime(0);
    setIsPlaying(false);

    setSourceVideoSize(record.sourceVideoSize);

    setFps(record.fps);
    setZoom(record.zoom);
    setRotation(record.rotation);
    setPanX(record.panX);
    setPanY(record.panY);

    setGuideGapPx(record.guideGapPx);
    setGuideOrientation(record.guideOrientation);
    setGuideCenterX(record.guideCenterX);
    setGuideCenterY(record.guideCenterY);

    setTracks(record.tracks);
    setActiveTrackId(record.activeTrackId ?? record.tracks[0]?.id ?? null);
    setTrackingEnabled(false);

    setSaveStatus(`Loaded saved video: ${record.fileName}`);
  }

  async function deleteSavedVideo(record: SavedVideoRecord) {
    await deleteVideoFromDb(record.id);

    if (currentSavedVideoId === record.id) {
      setCurrentSavedVideoId(null);
      setSaveStatus("Deleted saved copy. Current video is still open but not saved.");
    } else {
      setSaveStatus(`Deleted: ${record.fileName}`);
    }

    await refreshSavedVideos(selectedProjectId);
  }
  async function exportProjectBackup() {
  if (!selectedProjectId || !selectedProject) {
    setSaveStatus("Select a project first.");
    return;
  }

  setSaveStatus("Preparing backup file...");

  const videos = await getVideosByProjectFromDb(selectedProjectId);

  const backupVideos: BackupVideoRecord[] = await Promise.all(
    videos.map(async (video) => {
      const { videoBlob, ...videoWithoutBlob } = video;

      return {
        ...videoWithoutBlob,
        videoDataUrl: await blobToDataUrl(videoBlob),
        videoType: videoBlob.type,
      };
    })
  );

  const backup: ProjectBackupFile = {
    app: "bacteria-movement-tracker",
    version: 1,
    exportedAt: new Date().toISOString(),
    project: selectedProject,
    videos: backupVideos,
  };

  const backupBlob = new Blob([JSON.stringify(backup, null, 2)], {
    type: "application/json",
  });

  const url = URL.createObjectURL(backupBlob);

  const link = document.createElement("a");
  link.href = url;
  link.download = `${sanitizeFileName(
    selectedProject.name
  )}_bacteria_tracker_backup.json`;
  link.click();

  URL.revokeObjectURL(url);

  setSaveStatus(`Backup exported for project: ${selectedProject.name}`);
}

function openBackupImportWindow() {
  backupInputRef.current?.click();
}

async function handleBackupImport(event: ChangeEvent<HTMLInputElement>) {
  const file = event.target.files?.[0];

  if (!file) return;

  try {
    setSaveStatus("Importing backup...");

    const text = await file.text();
    const backup = JSON.parse(text) as ProjectBackupFile;

    if (
      backup.app !== "bacteria-movement-tracker" ||
      backup.version !== 1 ||
      !backup.project ||
      !Array.isArray(backup.videos)
    ) {
      setSaveStatus("Invalid backup file.");
      return;
    }

    const importedProject: Project = {
      id: createId(),
      name: `${backup.project.name} imported`,
      createdAt: new Date().toISOString(),
    };

    await saveProjectToDb(importedProject);

    for (const backupVideo of backup.videos) {
      const { videoDataUrl, videoType, ...videoWithoutDataUrl } = backupVideo;

      const importedVideo: SavedVideoRecord = {
        ...videoWithoutDataUrl,
        id: createId(),
        projectId: importedProject.id,
        savedAt: backupVideo.savedAt ?? new Date().toISOString(),
        videoBlob: dataUrlToBlob(videoDataUrl),
      };

      await saveVideoToDb(importedVideo);
    }

    await refreshProjects();

    setSelectedProjectId(importedProject.id);
    await refreshSavedVideos(importedProject.id);

    setSaveStatus(
      `Imported backup: ${importedProject.name} with ${backup.videos.length} saved videos.`
    );
  } catch (error) {
    console.error(error);
    setSaveStatus("Could not import backup. Please check the backup file.");
  } finally {
    event.target.value = "";
  }
}
function renderSegmentVelocityGraph() {
  const chartWidth = 1000;
  const chartHeight = 360;

  const paddingLeft = 90;
  const paddingRight = 30;
  const paddingTop = 30;
  const paddingBottom = 70;

  const plotWidth = chartWidth - paddingLeft - paddingRight;
  const plotHeight = chartHeight - paddingTop - paddingBottom;

  const chartSeries = tracks
    .map((track) => {
      const rows = calculateTrackingRows(track.points);

      const values = rows
        .filter((row) => row.segmentVelocityUmPerS !== null)
        .map((row) => ({
          pointNumber: row.pointNumber,
          velocityMPerS: (row.segmentVelocityUmPerS ?? 0) * 1e-6,
        }));

      return {
        trackId: track.id,
        name: track.name,
        values,
      };
    })
    .filter((series) => series.values.length > 0);

  if (chartSeries.length === 0) {
    return (
      <div className="chart-empty">
        Track at least two points for one bacterium to show the segment velocity graph.
      </div>
    );
  }

  const allValues = chartSeries.flatMap((series) => series.values);
  const maxPointNumber = Math.max(
    ...allValues.map((value) => value.pointNumber),
    2
  );

  const maxVelocity = Math.max(
    ...allValues.map((value) => value.velocityMPerS),
    1e-12
  );

  const yMax = maxVelocity * 1.15;

  function getX(pointNumber: number) {
    if (maxPointNumber <= 2) {
      return paddingLeft + plotWidth / 2;
    }

    return (
      paddingLeft +
      ((pointNumber - 2) / (maxPointNumber - 2)) * plotWidth
    );
  }

  function getY(velocityMPerS: number) {
    return paddingTop + plotHeight - (velocityMPerS / yMax) * plotHeight;
  }

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((fraction) => {
    const value = yMax * fraction;
    return {
      value,
      y: getY(value),
    };
  });

  const xTicks = Array.from(
    { length: Math.max(0, maxPointNumber - 1) },
    (_, index) => index + 2
  );

  return (
    <div className="chart-card">
      <div className="chart-header">
        <div>
          <h3>Segment velocity graph</h3>
          <p>
            Each line shows segment velocity between consecutive clicked points.
          </p>
        </div>
      </div>

      <div className="chart-scroll">
        <svg
          className="velocity-chart"
          viewBox={`0 0 ${chartWidth} ${chartHeight}`}
          role="img"
          aria-label="Segment velocity graph"
        >
          <line
            className="chart-axis"
            x1={paddingLeft}
            y1={paddingTop}
            x2={paddingLeft}
            y2={paddingTop + plotHeight}
          />
          <line
            className="chart-axis"
            x1={paddingLeft}
            y1={paddingTop + plotHeight}
            x2={paddingLeft + plotWidth}
            y2={paddingTop + plotHeight}
          />

          {yTicks.map((tick) => (
            <g key={tick.value}>
              <line
                className="chart-grid-line"
                x1={paddingLeft}
                y1={tick.y}
                x2={paddingLeft + plotWidth}
                y2={tick.y}
              />
              <text
                className="chart-y-label"
                x={paddingLeft - 12}
                y={tick.y + 4}
                textAnchor="end"
              >
                {formatAxisVelocity(tick.value)}
              </text>
            </g>
          ))}

          {xTicks.map((pointNumber) => {
            const x = getX(pointNumber);

            return (
              <g key={pointNumber}>
                <line
                  className="chart-x-tick"
                  x1={x}
                  y1={paddingTop + plotHeight}
                  x2={x}
                  y2={paddingTop + plotHeight + 6}
                />
                <text
                  className="chart-x-label"
                  x={x}
                  y={paddingTop + plotHeight + 26}
                  textAnchor="middle"
                >
                  {pointNumber}
                </text>
              </g>
            );
          })}

          <text
            className="chart-axis-title"
            x={paddingLeft + plotWidth / 2}
            y={chartHeight - 18}
            textAnchor="middle"
          >
            Point number
          </text>

          <text
            className="chart-axis-title"
            x={18}
            y={paddingTop + plotHeight / 2}
            textAnchor="middle"
            transform={`rotate(-90 18 ${paddingTop + plotHeight / 2})`}
          >
            Segment velocity (m/s)
          </text>

          {chartSeries.map((series, seriesIndex) => {
            const pointsString = series.values
              .map((value) => {
                return `${getX(value.pointNumber)},${getY(value.velocityMPerS)}`;
              })
              .join(" ");

            return (
              <g key={series.trackId}>
                <polyline
                  className={`chart-line chart-line-${seriesIndex % 8}`}
                  points={pointsString}
                  fill="none"
                />

                {series.values.map((value) => (
                  <circle
                    key={`${series.trackId}-${value.pointNumber}`}
                    className={`chart-point chart-line-${seriesIndex % 8}`}
                    cx={getX(value.pointNumber)}
                    cy={getY(value.velocityMPerS)}
                    r="4"
                  >
                    <title>
                      {series.name}, point {value.pointNumber}:{" "}
                      {value.velocityMPerS.toExponential(3)} m/s
                    </title>
                  </circle>
                ))}
              </g>
            );
          })}
        </svg>
      </div>

      <div className="chart-legend">
        {chartSeries.map((series, seriesIndex) => (
          <div key={series.trackId} className="legend-item">
            <span className={`legend-color chart-line-${seriesIndex % 8}`} />
            <span>{series.name}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
  function exportCsv() {
    const projectName = selectedProject?.name ?? "Unassigned project";

    const header = [
      "project",
      "video_file",
      "bacteria",
      "point",
      "frame",
      "time_s",
      "x_px",
      "y_px",
      "segment_distance_px",
      "segment_distance_um",
      "segment_time_s",
      "segment_velocity_m_per_s",
      "total_distance_px",
      "total_distance_um",
      "total_time_s",
      "final_average_velocity_m_per_s",
      "scale_um_per_px",
      "guide_gap_px_per_20um",
    ].join(",");

    const rows = tracks.flatMap((track) => {
      const trackingRows = calculateTrackingRows(track.points);

      return trackingRows.map((row, rowIndex) => {
        const isLastPoint = rowIndex === trackingRows.length - 1;

        return [
          projectName,
          fileName,
          track.name,
          row.pointNumber,
          row.frame,
          row.time.toFixed(3),
          row.xPx.toFixed(2),
          row.yPx.toFixed(2),
          row.segmentDistancePx?.toFixed(3) ?? "",
          row.segmentDistanceUm?.toFixed(3) ?? "",
          row.segmentTime?.toFixed(3) ?? "",
          convertUmPerSToMPerS(row.segmentVelocityUmPerS),
          row.totalDistancePx.toFixed(3),
          row.totalDistanceUm.toFixed(3),
          row.totalTime.toFixed(3),
          isLastPoint ? convertUmPerSToMPerS(row.averageVelocityUmPerS) : "",
          umPerPx.toFixed(6),
          safeGuideGapPx,
        ].join(",");
      });
    });

    const csvContent = [header, ...rows].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv" });
    const url = URL.createObjectURL(blob);

    const link = document.createElement("a");
    link.href = url;
    link.download = `${projectName}_${fileName}_tracking_velocity.csv`;
    link.click();

    URL.revokeObjectURL(url);
  }

  const currentFrame = Math.round(currentTime * fps);

  const leftGuideX = guideCenterX - safeGuideGapPx / 2;
  const rightGuideX = guideCenterX + safeGuideGapPx / 2;

  const topGuideY = guideCenterY - safeGuideGapPx / 2;
  const bottomGuideY = guideCenterY + safeGuideGapPx / 2;

  const activeRows = activeTrack
    ? calculateTrackingRows(activeTrack.points)
    : [];
  const latestActiveRow = activeRows[activeRows.length - 1];

  const totalTrackedPoints = tracks.reduce(
    (total, track) => total + track.points.length,
    0
  );

  return (
    <main className="app">
      <h1>Akmal Punya Tracker DEP</h1>

      <section className="library-panel">
        <h2>Project library</h2>

        <div className="library-grid">
          <div className="project-create">
            <label>
              New project / bacteria type
              <input
                type="text"
                value={newProjectName}
                placeholder="Example: E. coli"
                onChange={(event) => setNewProjectName(event.target.value)}
              />
            </label>

            <button onClick={createProject}>Create project</button>
          </div>
          
          <label className="project-select">
            Current project
            <select
              value={selectedProjectId}
              onChange={(event) => setSelectedProjectId(event.target.value)}
            >
              <option value="">No project selected</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>

          <div className="save-current-box">
            <button
              onClick={saveCurrentVideoToLibrary}
              disabled={!videoUrl || !selectedProjectId}
            >
              Save / update current video
            </button>

            {currentSavedVideoId ? (
              <span>Current video is linked to saved library.</span>
            ) : (
              <span>Current video is not saved yet.</span>
            )}
          </div>
          <div className="backup-box">
  <button onClick={exportProjectBackup} disabled={!selectedProjectId}>
    Export project backup
  </button>

  <button
  onClick={exportProjectTrainingDataset}
  disabled={!selectedProjectId || savedVideos.length === 0}
>
  Export Project AI Dataset
</button>

{aiExportProgress !== null && (
  <div className="ai-export-progress">
    <div className="ai-export-progress-label">
      Exporting AI dataset: {aiExportProgress}%
    </div>

    <div className="ai-export-progress-bar">
      <div
        className="ai-export-progress-fill"
        style={{ width: `${aiExportProgress}%` }}
      />
    </div>
  </div>
)}

  <button onClick={exportProjectExcel} disabled={!selectedProjectId || savedVideos.length === 0}>
    Export Project Excel
  </button>

  <button
  onClick={exportCurrentVideoTrainingDataset}
  disabled={!videoUrl || tracks.length === 0}
>
  Export AI training dataset
</button>

<button
  className="danger-button"
  onClick={deleteSelectedProject}
  disabled={!selectedProjectId}
>
  Delete selected project
</button>

  <button onClick={openBackupImportWindow}>Import backup</button>

  <input
    ref={backupInputRef}
    type="file"
    accept="application/json,.json"
    onChange={handleBackupImport}
    className="hidden-backup-input"
  />

  <span>Backup includes videos, tracks, alignment, and guide settings.</span>
</div>
        </div>

        {saveStatus && <p className="save-status">{saveStatus}</p>}

        {selectedProjectId && (
          <div className="saved-video-list">
            <h3>
              Saved videos in{" "}
              <span className="highlight">{selectedProject?.name}</span>
            </h3>

            {savedVideos.length === 0 ? (
              <p className="empty-track">No saved videos in this project yet.</p>
            ) : (
              savedVideos.map((video) => (
                <div key={video.id} className="saved-video-card">
                  <div>
                    <strong>{video.fileName}</strong>
                    <p>
                      Saved: {new Date(video.savedAt).toLocaleString()} | Tracks:{" "}
                      {video.tracks.length}
                    </p>
                  </div>

                  <div className="saved-video-actions">
                    <button onClick={() => loadSavedVideo(video)}>Load</button>
                    <button onClick={() => deleteSavedVideo(video)}>
                      Delete saved copy
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </section>

      <section className="panel">
        <label className="upload-box">
          Upload microscope video
          <input type="file" accept="video/*" onChange={handleVideoUpload} />
        </label>

        <div className="settings">
          <label>
            FPS:
            <input
              type="number"
              value={fps}
              min="1"
              onChange={(event) => setFps(Number(event.target.value))}
            />
          </label>
        </div>

        {fileName && <p className="file-name">{fileName}</p>}
      </section>

      {videoUrl ? (
        <>
          <section className="alignment-panel">
            <h2>Video alignment</h2>

            <div className="composition-info">
              <p>
                <strong>Fixed composition:</strong> {COMPOSITION_WIDTH} ×{" "}
                {COMPOSITION_HEIGHT} px
              </p>
              <p>
                <strong>Scale reference:</strong> {safeGuideGapPx} px = 20 µm
              </p>
              <p>
                <strong>Current scale:</strong> {umPerPx.toFixed(4)} µm/px
              </p>
            </div>

            <div className="control-grid">
              <label>
                Zoom / video scale
                <input
                  type="range"
                  min="0.25"
                  max="5"
                  step="0.01"
                  value={zoom}
                  onChange={(event) => setZoom(Number(event.target.value))}
                />
                <span>{zoom.toFixed(2)}×</span>
              </label>

              <label>
                Rotation
                <input
                  type="range"
                  min="-15"
                  max="15"
                  step="0.1"
                  value={rotation}
                  onChange={(event) =>
                    setRotation(Number(event.target.value))
                  }
                />
                <span>{rotation.toFixed(1)}°</span>
              </label>

              <label>
                Pan X
                <input
                  type="range"
                  min="-960"
                  max="960"
                  step="1"
                  value={panX}
                  onChange={(event) => setPanX(Number(event.target.value))}
                />
                <span>{panX}px</span>
              </label>

              <label>
                Pan Y
                <input
                  type="range"
                  min="-540"
                  max="540"
                  step="1"
                  value={panY}
                  onChange={(event) => setPanY(Number(event.target.value))}
                />
                <span>{panY}px</span>
              </label>

              <label>
                Guide gap
                <input
                  type="number"
                  min="1"
                  value={safeGuideGapPx}
                  step="1"
                  onChange={(event) =>
                    setGuideGapPx(Math.max(1, Number(event.target.value) || 1))
                  }
                />
                <span>px per 20 µm</span>
              </label>

              <label>
                Guide type
                <select
                  value={guideOrientation}
                  onChange={(event) =>
                    setGuideOrientation(event.target.value as GuideOrientation)
                  }
                >
                  <option value="vertical">Vertical lines</option>
                  <option value="horizontal">Horizontal lines</option>
                </select>
              </label>

              <label>
                Guide center X
                <input
                  type="range"
                  min="0"
                  max={COMPOSITION_WIDTH}
                  step="1"
                  value={guideCenterX}
                  onChange={(event) =>
                    setGuideCenterX(Number(event.target.value))
                  }
                />
                <span>{guideCenterX}px</span>
              </label>

              <label>
                Guide center Y
                <input
                  type="range"
                  min="0"
                  max={COMPOSITION_HEIGHT}
                  step="1"
                  value={guideCenterY}
                  onChange={(event) =>
                    setGuideCenterY(Number(event.target.value))
                  }
                />
                <span>{guideCenterY}px</span>
              </label>
            </div>

            <div className="controls">
              <button onClick={resetVideoAlignment}>Reset video alignment</button>
              <button onClick={resetGuides}>Reset guide lines</button>
            </div>
          </section>

          <section className="tracking-panel">
            <h2>Tracking</h2>

            <div className="track-management">
              <button onClick={createNewBacteriaTrack}>+ New bacteria</button>

              <label className="track-select">
                Active bacteria:
                <select
                  value={activeTrackId ?? ""}
                  onChange={(event) => setActiveTrackId(event.target.value)}
                >
                  {tracks.map((track) => (
                    <option key={track.id} value={track.id}>
                      {track.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="track-name">
                Rename:
                <input
                  type="text"
                  value={activeTrack?.name ?? ""}
                  onChange={(event) => renameActiveTrack(event.target.value)}
                />
              </label>
            </div>

            <div className="controls">
              <button
                className={trackingEnabled ? "active-button" : ""}
                onClick={() => setTrackingEnabled(!trackingEnabled)}
              >
                {trackingEnabled ? "Tracking mode: ON" : "Tracking mode: OFF"}
              </button>

              <button
                onClick={undoLastPoint}
                disabled={!activeTrack || activeTrack.points.length === 0}
              >
                Undo active point
              </button>

              <button
                onClick={clearActiveTrackPoints}
                disabled={!activeTrack || activeTrack.points.length === 0}
              >
                Clear active bacteria
              </button>

              <button onClick={deleteActiveTrack} disabled={tracks.length <= 1}>
                Delete active bacteria
              </button>

              <button onClick={exportCsv} disabled={totalTrackedPoints === 0}>
                Export CSV
              </button>
            </div>

            <div className="tracking-summary">
              <p>
                <strong>Project:</strong> {selectedProject?.name ?? "-"}
              </p>

              <p>
                <strong>Total bacteria:</strong> {tracks.length}
              </p>

              <p>
                <strong>Active bacteria:</strong> {activeTrack?.name ?? "-"}
              </p>

              <p>
                <strong>Active points:</strong> {activeTrack?.points.length ?? 0}
              </p>

              <p>
                <strong>Final active average velocity:</strong>{" "}
                {formatVelocityMPerS(latestActiveRow?.averageVelocityUmPerS)}
              </p>

              <p>
                <strong>Shortcuts:</strong> A = previous frame, D = next frame,
                Spacebar = play/pause
              </p>
            </div>
          </section>

          <section className="video-section">
            <div className="stage-scroll">
              <div className="composition-stage">
                <video
                  ref={videoRef}
                  src={videoUrl}
                  onLoadedMetadata={handleLoadedMetadata}
                  onTimeUpdate={handleTimeUpdate}
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  className="video-layer"
                  style={{
                    transform: `translate(${panX}px, ${panY}px) rotate(${rotation}deg) scale(${zoom})`,
                  }}
                />

                <div
                  className={
                    trackingEnabled
                      ? "tracking-click-layer enabled"
                      : "tracking-click-layer"
                  }
                  onPointerDown={handleTrackingPointerDown}
                  onPointerMove={handleTrackingPointerMove}
                  onPointerUp={handleTrackingPointerUp}
                  onPointerCancel={handleTrackingPointerCancel}
                />

                {precisionMode && precisionPoint && (
                  <div
                    className="precision-lens"
                    style={{
                      left: `${Math.min(
                        COMPOSITION_WIDTH - PRECISION_LENS_SIZE / 2 - 12,
                        Math.max(PRECISION_LENS_SIZE / 2 + 12, precisionPoint.xPx)
                      )}px`,
                      top: `${
                        precisionPoint.yPx > PRECISION_LENS_SIZE + 90
                          ? precisionPoint.yPx - PRECISION_LENS_SIZE / 2 - 90
                          : precisionPoint.yPx + PRECISION_LENS_SIZE / 2 + 90
                      }px`,
                    }}
                  >
                    <canvas ref={precisionCanvasRef} />
                    <div className="precision-lens-label">Precision mode</div>
                  </div>
                )}

                {tracks.map((track) =>
                  track.points.map((point) => (
                    <div
                      key={`${track.id}-${point.id}`}
                      className={
                        track.id === activeTrackId
                          ? "marker active-marker"
                          : "marker inactive-marker"
                      }
                      style={{
                        left: `${point.xPx}px`,
                        top: `${point.yPx}px`,
                      }}
                      title={track.name}
                    />
                  ))
                )}

                {guideOrientation === "vertical" ? (
                  <>
                    <div
                      className="guide-line vertical"
                      style={{ left: `${leftGuideX}px` }}
                    />
                    <div
                      className="guide-line vertical"
                      style={{ left: `${rightGuideX}px` }}
                    />
                    <div
                      className="guide-label"
                      style={{
                        left: `${guideCenterX}px`,
                        top: "16px",
                      }}
                    >
                      {safeGuideGapPx}px = 20 µm
                    </div>
                  </>
                ) : (
                  <>
                    <div
                      className="guide-line horizontal"
                      style={{ top: `${topGuideY}px` }}
                    />
                    <div
                      className="guide-line horizontal"
                      style={{ top: `${bottomGuideY}px` }}
                    />
                    <div
                      className="guide-label"
                      style={{
                        left: "16px",
                        top: `${guideCenterY}px`,
                      }}
                    >
                      {safeGuideGapPx}px = 20 µm
                    </div>
                  </>
                )}

                <div className="composition-label">1920 × 1080 composition</div>
              </div>
            </div>

            <div className="controls">
              <button onClick={togglePlayPause}>
                {isPlaying ? "Pause" : "Play"}
              </button>
              <button onClick={goBackOneFrame}>◀ Previous frame</button>
              <button onClick={goForwardOneFrame}>Next frame ▶</button>
            </div>

            <div className="info-box">
              <p>
                <strong>Current time:</strong> {currentTime.toFixed(3)} s
              </p>
              <p>
                <strong>Current frame:</strong> {currentFrame}
              </p>
              <p>
                <strong>Source video size:</strong> {sourceVideoSize.width} ×{" "}
                {sourceVideoSize.height} px
              </p>
              <p>
                <strong>Composition size:</strong> {COMPOSITION_WIDTH} ×{" "}
                {COMPOSITION_HEIGHT} px
              </p>
              <p>
                <strong>Velocity scale:</strong> {umPerPx.toFixed(4)} µm/px
              </p>
            </div>
{renderSegmentVelocityGraph()}
            <div className="track-tables">
              {tracks.map((track) => {
                const trackingRows = calculateTrackingRows(track.points);

                return (
                  <div key={track.id} className="track-table-card">
                    <h3>{track.name}</h3>

                    {trackingRows.length === 0 ? (
                      <p className="empty-track">No points tracked yet.</p>
                    ) : (
                      <table className="points-table">
                        <thead>
                          <tr>
                            <th>Point</th>
                            <th>Frame</th>
                            <th>Time (s)</th>
                            <th>X (px)</th>
                            <th>Y (px)</th>
                            <th>Segment distance (µm)</th>
                            <th>Segment velocity (m/s)</th>
                            <th>Final average velocity (m/s)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {trackingRows.map((row, rowIndex) => {
                            const isLastPoint =
                              rowIndex === trackingRows.length - 1;

                            return (
                              <tr key={row.id}>
                                <td>{row.pointNumber}</td>
                                <td>{row.frame}</td>
                                <td>{row.time.toFixed(3)}</td>
                                <td>{row.xPx.toFixed(2)}</td>
                                <td>{row.yPx.toFixed(2)}</td>
                                <td>
                                  {row.segmentDistanceUm !== null
                                    ? row.segmentDistanceUm.toFixed(3)
                                    : "-"}
                                </td>
                                <td>
                                  {formatVelocityMPerS(
                                    row.segmentVelocityUmPerS
                                  )}
                                </td>
                                <td>
                                  {isLastPoint
                                    ? formatVelocityMPerS(
                                        row.averageVelocityUmPerS
                                      )
                                    : "-"}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </>
      ) : (
        <p className="hint">Upload a video to start alignment.</p>
      )}
    </main>
  );
}

export default App;


