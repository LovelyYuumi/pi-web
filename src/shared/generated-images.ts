export const GENERATED_IMAGE_DIRECTORY = ".pi-studio-images";

const GENERATED_IMAGE_NAME = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\.(?:png|jpg|webp)$/;

export function isGeneratedImagePath(path: string): boolean {
  const prefix = `${GENERATED_IMAGE_DIRECTORY}/`;
  return path.startsWith(prefix) && GENERATED_IMAGE_NAME.test(path.slice(prefix.length));
}
