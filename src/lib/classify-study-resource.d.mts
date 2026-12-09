export function classifyStudyResource(file: Pick<File, 'name' | 'type'>): 'pdf' | 'audio' | 'video' | 'image' | null;
