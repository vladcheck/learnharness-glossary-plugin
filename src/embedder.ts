/**
 * Local multilingual sentence embeddings (ADR 0001) via @xenova/transformers:
 * mean pooling over token embeddings, L2-normalized, so cosine similarity is
 * a plain dot product clamped to [0, 1] (GLOSSARY.md: Confidence).
 *
 * The pipeline initializes lazily on first use — the ~120 MB model download
 * lands in <dataDirectory>/model-cache — and every embedding call is
 * serialized, so concurrent scans never race the one-time init. A failed
 * init is retried by the next call; failures surface to callers as
 * rejections so the backend can degrade instead of crashing.
 */
import { createRequire } from "node:module";
import path from "node:path";

export const EMBEDDING_MODEL_ID = "Xenova/paraphrase-multilingual-MiniLM-L12-v2";
const EMBEDDING_DIMENSIONS = 384;

interface MeanPoolTensor {
  dims: number[];
  data: Float32Array | number[];
}
type FeatureExtractor = (
  text: string,
  options: { pooling: "mean"; normalize: boolean },
) => Promise<MeanPoolTensor>;
interface TransformersLike {
  env: { cacheDir: string };
  pipeline(
    task: "feature-extraction",
    model: string,
    options: { quantized: boolean },
  ): Promise<FeatureExtractor>;
}

export interface Embedder {
  modelId: string;
  embed(text: string): Promise<number[]>;
}

// CommonJS runtime require kept opaque to esbuild: the build guard only
// Accepts src/ inputs, so runtime dependencies must stay in node_modules and
// Resolve from the installed plugin's dependencies.
const requireRuntime = createRequire(__filename);

export function createEmbedder(dataDirectory: string): Embedder {
  let engine: Promise<FeatureExtractor> | null = null,
    tail: Promise<unknown> = Promise.resolve();

  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
      const run = tail.then(work, work);
      tail = run.catch(() => undefined);
      return run;
    },
    ensureEngine = (): Promise<FeatureExtractor> => {
      if (engine) {
        return engine;
      }
      const transformers = requireRuntime("@xenova/transformers") as TransformersLike;
      // The cache location must be set before the first pipeline init.
      transformers.env.cacheDir = path.join(dataDirectory, "model-cache");
      const attempt = transformers.pipeline("feature-extraction", EMBEDDING_MODEL_ID, {
        quantized: true,
      });
      engine = attempt;
      attempt.catch(() => {
        if (engine === attempt) {
          engine = null;
        }
      });
      return attempt;
    };

  return {
    embed: (text: string): Promise<number[]> =>
      serialize(async () => {
        const extractor = await ensureEngine();
        const output = await extractor(text, { pooling: "mean", normalize: true });
        const vector = Array.from(output.data as Float32Array);
        if (vector.length !== EMBEDDING_DIMENSIONS) {
          throw new Error(
            `Unexpected embedding dimensionality ${vector.length} (expected ${EMBEDDING_DIMENSIONS})`,
          );
        }
        return vector;
      }),
    modelId: EMBEDDING_MODEL_ID,
  };
}

/** Cosine of two L2-normalized vectors, clamped to [0, 1]. */
export function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  for (let index = 0; index < a.length; index++) {
    dot += a[index] * b[index];
  }
  return Math.min(1, Math.max(0, dot));
}
