// Example glossary terms that come with the sample paper (assets/sample.pdf).
// They're flagged `example: true` and can be removed from the Glossary tab.
export const SAMPLE_TITLE = "Reading two X-rays as one shape (sample)";
export const SAMPLE_GLOSSARY = [
  { term: "attenuation", aliases: [], def: "How much an X-ray beam weakens as it passes through material. Dense tissue such as bone absorbs and scatters more of the beam, so it appears bright on a radiograph.\n\nEach pixel records attenuation summed along one ray, which is why depth is lost in a single projection." },
  { term: "projection matrix", aliases: ["camera matrix"], def: "A 3×4 matrix that maps a 3D point to its 2D position in an image. It combines where the source and detector sit with the imaging geometry.\n\nIt is found by calibration, for example with the Direct Linear Transformation." },
  { term: "Direct Linear Transformation", aliases: ["DLT"], def: "A calibration method that solves for the projection matrix as a linear least-squares problem, using at least six markers whose 3D positions are known. It estimates eleven independent parameters per view." },
  { term: "epipolar line", aliases: ["epipolar geometry", "epipolar lines"], def: "Given a point in one view, the line in the other view where its match must lie. It follows from the relative geometry of the two calibrated views, so it depends on each view's projection matrix." },
  { term: "statistical shape model", aliases: ["SSM"], def: "A model of a family of shapes as a mean shape plus weighted modes of variation, usually found with principal component analysis on corresponding surface points from many segmented CT scans." },
  { term: "principal component analysis", aliases: ["PCA"], def: "A method that finds the directions along which a dataset varies most. In a statistical shape model, each direction is one mode of variation." },
  { term: "digitally reconstructed radiograph", aliases: ["DRR"], def: "A simulated X-ray image made by casting rays through a 3D volume or model and summing attenuation along each ray. Comparing DRRs with real radiographs drives intensity-based fitting." },
];
