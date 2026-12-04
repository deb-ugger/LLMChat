using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Text.Json;
using System.Text.Json.Nodes;
using AssetsTools.NET;
using AssetsTools.NET.Extra;
using AssetsTools.NET.Texture;
using StbImageSharp;
using StbImageWriteSharp;

namespace LLMChat.UnityOffline;

public sealed record ImageReviewSnapshot(string Translation, string? TranslationTarget, string Error,
    string? ReviewedSource = null, string? ReviewedTranslation = null, string? ReviewedTarget = null,
    string? ReviewedModel = null, string? ReviewedPrompt = null);

public sealed class ImageRegion
{
    public string Text { get; set; } = "";
    public string Translation { get; set; } = "";
    public string? TranslationTarget { get; set; }
    public string? TranslationInput { get; set; }
    public bool? TranslationManual { get; set; }
    public double? Confidence { get; set; } = 0;
    public double X0 { get; set; } public double Y0 { get; set; }
    public double X1 { get; set; } public double Y1 { get; set; }
    public bool Selected { get; set; } = true;
    public bool ManualSelected { get; set; }
    public bool? OcrConfirmed { get; set; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public string? RedrawWorkflow { get; set; }
    public string ReviewReason { get; set; } = "";
    public string Error { get; set; } = "";
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public ImageReviewSnapshot? BeforeReview { get; set; }
}
public sealed class ImageResource
{
    public string Id { get; set; } = "";
    public string File { get; set; } = "";
    public string Container { get; set; } = "";
    public string ObjectId { get; set; } = "0";
    public string Kind { get; set; } = "texture";
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] public int? HidcFrame { get; set; }
    public string HidcPayload { get; set; } = "";
    [System.Text.Json.Serialization.JsonIgnore] public byte[]? HidcExpected { get; set; }
    public string Name { get; set; } = "";
    public int Width { get; set; } public int Height { get; set; }
    public string SourceFile { get; set; } = "";
    public string SourceHash { get; set; } = "";
    public string RenderedFile { get; set; } = "";
    public string RenderedHash { get; set; } = "";
    public string RenderedKind {get;set;} = "";
    public string? RenderedTarget { get; set; }
    public string? RenderedInput { get; set; }
    public bool NoTranslationNeeded { get; set; }
    public string DependencyFile { get; set; } = "";
    public string DependencyHash { get; set; } = "";
    public bool Selected { get; set; } = true;
    public bool? SelectionManual { get; set; }
    public System.Text.Json.Nodes.JsonNode? Screening { get; set; }
    public bool OcrCompleted { get; set; }
    public bool Completed { get; set; }
    public string Error { get; set; } = "";
    public List<ImageRegion> Regions { get; set; } = [];

    internal ImageResource ForMosaicExport(string renderedFile, string renderedHash)
    {
        var image = (ImageResource)MemberwiseClone();
        image.RenderedFile = renderedFile; image.RenderedHash = renderedHash;
        return image;
    }
}

public sealed record ImageCacheCleanup(int Removed,List<string> Errors);

public static class ImageResources
{
    public sealed class TextureScanCache
    {
        public sealed class Index
        {
            public string Root { get; set; } = "";
            public Dictionary<string, string> Hashes { get; set; } = [];
            public List<ImageResource> Images { get; set; } = [];
        }
        readonly string folder;
        readonly Index index;
        readonly Dictionary<string, ImageResource> images;
        public int Hits { get; private set; }
        public TextureScanCache(string root, string previousFolder)
        {
            folder = Path.GetFullPath(previousFolder);
            var projects = Path.GetFullPath(Path.Combine(GameWorkspace.WorkRoot(root), "projects")) + Path.DirectorySeparatorChar;
            if (!folder.StartsWith(projects, StringComparison.OrdinalIgnoreCase)) throw new Exception("原图复用目录不属于游戏工程");
            using var input = File.OpenRead(Path.Combine(folder, "unity-project.json"));
            index = System.Text.Json.JsonSerializer.Deserialize<Index>(input, Program.Json) ?? throw new Exception("原图缓存索引无效");
            if (!Path.GetFullPath(index.Root).Equals(Path.GetFullPath(root), StringComparison.OrdinalIgnoreCase)) throw new Exception("原图缓存属于其他游戏");
            images = index.Images.Where(image => image.SourceFile.Length > 0).ToDictionary(image => image.Id);
        }
        public bool Copy(Project project, ImageResource image) =>
            Copy(project, image, new Lazy<string>(() => Program.Hash(Program.Within(project.Root, image.File))));
        public bool Copy(Project project, ImageResource image, Lazy<string> sourceDigest)
        {
            if (!images.TryGetValue(image.Id, out var saved) || saved.Width != image.Width || saved.Height != image.Height || saved.DependencyHash != image.DependencyHash) return false;
            if (!index.Hashes.TryGetValue(image.File, out var hash) || sourceDigest.Value != hash) return false;
            var source = Program.Within(folder, saved.SourceFile);
            if (!File.Exists(source) || Program.Hash(source) != saved.SourceHash) return false;
            var relative = "images/source/" + image.Id + ".png";
            var target = Program.Within(project.Folder, relative);
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            File.Copy(source, target, true);
            image.SourceFile = relative; image.SourceHash = saved.SourceHash;
            Hits++;
            return true;
        }
    }
    public static object Preview(Request request) {
        Program.CheckStop(request, "");
        var project = request.Project ?? Program.Load(Path.Combine(request.Path, "unity-project.json"));
        if (!request.Thumbnail && string.IsNullOrEmpty(request.ImageId)) {
            if (project.Images.Count > 16) throw new Exception("单次原图准备请求不能超过 16 张");
            return new { errors = HidcImages.PrepareSources(project, () => Program.CheckStop(request, "")) };
        }
        if(request.Thumbnail&&string.IsNullOrEmpty(request.ImageId)){
            if(project.Images.Count>8)throw new Exception("单次缩略图请求不能超过 8 张");
            return new { images=project.Images.Select(item=>{
                try{return (object)new {id=item.Id,preview=Preview(new Request {Project=new Project {Folder=project.Folder,Images=[item]},ImageId=item.Id,Thumbnail=true,StopFile=request.StopFile})};}
                catch(Exception error){return new {id=item.Id,error=error.Message};}
            }).ToArray()};
        }
        var image = project.Images.SingleOrDefault(i => i.Id == request.ImageId) ?? throw new Exception("图片不属于当前工程");
        HidcImages.EnsureSource(project, image, () => Program.CheckStop(request, ""));
        if (image.SourceFile.Length == 0) throw new Exception("没有可读取的原图");
        var source=Program.Within(project.Folder,image.SourceFile);
        var info=new FileInfo(source);
        var cacheKey=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes("thumb-v1|"+image.Id+"|"+image.SourceHash+"|"+info.Length+"|"+info.LastWriteTimeUtc.Ticks)));
        var cache=Program.Within(project.Folder,Path.Combine("preview-cache",cacheKey+".png"));var opaqueCache=cache+".opaque.png";
        if(request.Thumbnail&&File.Exists(cache))return new {data=Convert.ToBase64String(File.ReadAllBytes(cache)),opaque=File.Exists(opaqueCache)?Convert.ToBase64String(File.ReadAllBytes(opaqueCache)):"",fullyTransparent=File.Exists(opaqueCache)};
        var bytes = File.ReadAllBytes(source);
        var pixels = ImageResult.FromMemory(bytes, StbImageSharp.ColorComponents.RedGreenBlueAlpha);
        Program.CheckStop(request, "");
        var fullyTransparent = true;
        for (var i = 3; i < pixels.Data.Length; i += 4) if (pixels.Data[i] != 0) { fullyTransparent = false; break; }
        var rgba = pixels.Data; var width = pixels.Width; var height = pixels.Height;
        if (request.Thumbnail && Math.Max(width, height) > 256) {
            var scale = 256d / Math.Max(width, height); var w = Math.Max(1, (int)Math.Round(width * scale)); var h = Math.Max(1, (int)Math.Round(height * scale));
            var resized = new byte[w * h * 4];
            for (var y = 0; y < h; y++) { Program.CheckStop(request, ""); for (var x = 0; x < w; x++) Array.Copy(rgba, ((y * height / h) * width + x * width / w) * 4, resized, (y * w + x) * 4, 4); }
            rgba = resized; width = w; height = h;
            using var thumbnail = new MemoryStream(); new ImageWriter().WritePng(rgba, width, height, StbImageWriteSharp.ColorComponents.RedGreenBlueAlpha, thumbnail); bytes = thumbnail.ToArray();
        }
        var opaque = "";
        if (fullyTransparent) {
            for (var i = 3; i < rgba.Length; i += 4) rgba[i] = 255;
            using var output = new MemoryStream();
            new ImageWriter().WritePng(rgba, width, height, StbImageWriteSharp.ColorComponents.RedGreenBlueAlpha, output);
            var opaqueBytes=output.ToArray();opaque = Convert.ToBase64String(opaqueBytes);
            if(request.Thumbnail){Directory.CreateDirectory(Path.GetDirectoryName(cache)!);File.WriteAllBytes(opaqueCache,opaqueBytes);}
        }
        if(request.Thumbnail){Directory.CreateDirectory(Path.GetDirectoryName(cache)!);File.WriteAllBytes(cache,bytes);}
        return new { data = Convert.ToBase64String(bytes), opaque, fullyTransparent };
    }
    static string Id(string file, string container, string id) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(file + "\n" + container + "\n" + id))).ToLowerInvariant();
    internal static string Png(byte[] rgba, int width, int height, string path) {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        using var output = File.Create(path);
        using var sha = SHA256.Create();
        using var hashing = new CryptoStream(output, sha, CryptoStreamMode.Write, leaveOpen: true);
        FastPng.Write(rgba, width, height, hashing);
        hashing.FlushFinalBlock();
        return Convert.ToHexString(sha.Hash!);
    }
    static void Dimensions(int width, int height) {
        if (width <= 0 || height <= 0 || (long)width * height > 64 * 1024 * 1024) throw new Exception("图片尺寸无效或超过 6400 万像素，未解码");
    }
    public static HashSet<long> FontTextures(AssetsManager manager, AssetsFileInstance instance) {
        var result = new HashSet<long>();
        foreach (var info in instance.file.Metadata.AssetInfos.Where(i => i.TypeId == 114)) {
            AssetTypeValueField field;
            try {
                var template = manager.GetTemplateBaseField(instance, info);
                if (!template.Children.Any(child => child.Name is "m_CharacterTable" or "m_glyphInfoList" or "mFont")) continue;
                field = manager.GetBaseField(instance, info);
            } catch { continue; }
            if (BitmapFontGenerator.FontKind(field) == null) continue;
            foreach (var reference in FontPreparation.References(field).Where(r => r.FileId == 0)) {
                if (!long.TryParse(reference.PathId, out var id)) continue;
                var target = instance.file.GetAssetInfo(id); if (target == null) continue;
                if (target.TypeId == 28) result.Add(id);
                if (target.TypeId != 21) continue;
                var material = manager.GetBaseField(instance, target);
                var textures = material["m_SavedProperties"]["m_TexEnvs"]["Array"];
                if (textures.IsDummy) continue;
                foreach (var entry in textures.Children.Where(e => e["first"].AsString == "_MainTex")) {
                    var pointer = entry["second"]["m_Texture"];
                    if (!pointer.IsDummy && pointer["m_FileID"].AsInt == 0) result.Add(pointer["m_PathID"].AsLong);
                }
            }
        }
        return result;
    }
    internal static void ScanTexture(Project project, AssetsFileInstance instance, AssetTypeValueField field, string file, string container, long objectId, bool fontAtlas, Dictionary<string, string> dependencyHashes, TextureScanCache? cache, Lazy<string> sourceDigest, Action<string>? report, ScanClock clock) {
        var image = new ImageResource { Id = Id(file, container, objectId.ToString()), File = file, Container = container, ObjectId = objectId.ToString(), Name = field["m_Name"].IsDummy ? objectId.ToString() : field["m_Name"].AsString };
        if (fontAtlas || Regex.IsMatch(image.Name, @"(?:font|sdf|lightmap|normalmap|_nrm(?:_|$))", RegexOptions.IgnoreCase)) return;
        project.Images.Add(image);
        try {
            var texture = TextureFile.ReadTextureFile(field);
            image.Width = texture.m_Width; image.Height = texture.m_Height; Dimensions(image.Width, image.Height);
            report?.Invoke($"检查图片 {image.Width}×{image.Height}");
            if (texture.m_TextureDimension != 2 || texture.m_ImageCount != 1) { project.Images.Remove(image); return; }
            if (texture.m_StreamData.size > 0 && !string.IsNullOrEmpty(texture.m_StreamData.path) && instance.parentBundle == null) {
                var dependency = Program.Within(project.Root, Path.GetRelativePath(project.Root, Path.GetFullPath(Path.Combine(Path.GetDirectoryName(instance.path)!, texture.m_StreamData.path))));
                image.DependencyFile = Path.GetRelativePath(project.Root, dependency);
                // Hundreds of textures can share a multi-gigabyte resS file.
                // Keep only its digest, scoped to this resource scan, never the file bytes.
                if (!dependencyHashes.TryGetValue(dependency, out var hash)) {
                    using var check = clock.Measure(ScanPhase.Check);
                    report?.Invoke("校验外部纹理数据");
                    dependencyHashes[dependency] = hash = Program.Hash(dependency);
                }
                image.DependencyHash = hash;
            }
            report?.Invoke("检查原图缓存");
            if (cache != null) {
                using var reuse = clock.Measure(ScanPhase.Reuse);
                if (cache.Copy(project, image, sourceDigest)) { report?.Invoke("已复用原图缓存"); return; }
            }
            using var decode = clock.Measure(ScanPhase.Decode);
            report?.Invoke($"解码图片 {image.Width}×{image.Height}");
            var encoded = texture.FillPictureData(instance) ?? throw new Exception("未找到纹理的外部 resS 数据");
            var rgba = texture.DecodeTextureRaw(encoded, false) ?? throw new Exception("当前纹理压缩格式不能解码");
            TextureOperations.FlipBGRA32Vertically(rgba, image.Width, image.Height);
            image.SourceFile = "images/source/" + image.Id + ".png";
            report?.Invoke($"编码并保存 PNG {image.Width}×{image.Height}");
            image.SourceHash = Png(rgba, image.Width, image.Height, Program.Within(project.Folder, image.SourceFile));
        } catch (Exception error) { image.Error = error.Message; image.Selected = false; image.SourceFile = ""; }
    }
    public static void ScanFile(Project project, string path, string relative) {
        var image = new ImageResource { Id = Id(relative, "", "0"), File = relative, Name = Path.GetFileName(path), Kind = "file" };
        project.Images.Add(image);
        try {
            using var input = File.OpenRead(path);
            var info = ImageInfo.FromStream(input) ?? throw new Exception("无法读取图片尺寸"); Dimensions(info.Width, info.Height); input.Position = 0;
            var pixels = ImageResult.FromStream(input, StbImageSharp.ColorComponents.RedGreenBlueAlpha);
            image.Width = pixels.Width; image.Height = pixels.Height; Dimensions(image.Width, image.Height);
            image.SourceFile = "images/source/" + image.Id + ".png";
            image.SourceHash = Png(pixels.Data, pixels.Width, pixels.Height, Program.Within(project.Folder, image.SourceFile));
        } catch (Exception error) { image.Error = error.Message; image.Selected = false; image.SourceFile = ""; }
    }
    public static object SaveRendered(Request request) {
        var project = request.Project ?? throw new Exception("缺少图片工程");
        if(request.CleanImageCache)return CleanupCache(project);
        var image = project.Images.SingleOrDefault(i => i.Id == request.ImageId) ?? throw new Exception("图片不属于当前工程");
        if (!Regex.IsMatch(image.Id, "^[a-f0-9]{64}$")) throw new Exception("无效图片标识");
        if (!File.Exists(Path.Combine(project.Folder, "unity-project.json"))) throw new Exception("图片工程尚未保存");
        if (request.ImageData.Length == 0) {
            WriteState(project.Folder, image);
            return new { path = image.RenderedFile, hash = image.RenderedHash };
        }
        HidcImages.EnsureSource(project, image);
        if (image.SourceFile.Length == 0 || image.Kind != "hidc" && Program.Hash(Program.Within(project.Folder, image.SourceFile)) != image.SourceHash) throw new Exception("原图缓存发生变化，请重新扫描");
        var png = Convert.FromBase64String(request.ImageData); Dimensions(image.Width, image.Height);
        if (png.Length < 24 || !png.AsSpan(0, 8).SequenceEqual(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 })) throw new Exception("请使用 PNG 格式的译图");
        if (System.Buffers.Binary.BinaryPrimitives.ReadUInt32BigEndian(png.AsSpan(16, 4)) != image.Width || System.Buffers.Binary.BinaryPrimitives.ReadUInt32BigEndian(png.AsSpan(20, 4)) != image.Height) throw new Exception("译图尺寸必须与原图一致");
        var pixels = ImageResult.FromMemory(png, StbImageSharp.ColorComponents.RedGreenBlueAlpha);
        if (pixels.Width != image.Width || pixels.Height != image.Height) throw new Exception("译图尺寸必须与原图一致");
        var revision=Convert.ToHexString(SHA256.HashData(png)).ToLowerInvariant();
        var relative = "images/rendered/" + image.Id + "-" + revision + ".png"; var path = Program.Within(project.Folder, relative);
        var hash = Png(pixels.Data, pixels.Width, pixels.Height, path);
        var cleanup=CleanupDraft(project,image,relative,request.SavedRenderedFile);
        return new { path = relative, hash,cacheErrors=cleanup.Errors };
    }
    static void WriteState(string folder, ImageResource image) {
        var state = Program.Within(folder, "images/state/" + image.Id + ".json");
        Directory.CreateDirectory(Path.GetDirectoryName(state)!);
        Program.WriteJson(state, image);
    }
    static string ImageResumePath(Project project) => Program.Within(project.Folder, "images/work-resumed.json");
    public static object SaveStates(Request request) {
        var project = request.Project ?? throw new Exception("缺少图片工程");
        var manifest = Program.Within(project.Folder, "unity-project.json");
        if (!File.Exists(manifest)) throw new Exception("图片工程尚未保存");
        if (project.Images.Count > 128 || project.Images.Any(image => !Regex.IsMatch(image.Id, "^[a-f0-9]{64}$")))
            throw new Exception("图片状态批次无效");
        foreach (var image in project.Images) { Program.CheckStop(request, project.Folder); WriteState(project.Folder, image); }
        if (request.ResumeImageWork && project.Images.Count != 0) {
            var resumed = ImageResumePath(project);
            if (!File.Exists(resumed) || File.GetLastWriteTimeUtc(resumed) <= File.GetLastWriteTimeUtc(manifest))
                Program.WriteJson(resumed, true);
        }
        var errors = new List<string>();
        var obsolete = request.ObsoleteRenderedFiles;
        foreach (var image in project.Images) {
            if (obsolete == null || !obsolete.TryGetValue(image.Id, out var previous) ||
                string.Equals(previous, image.RenderedFile, StringComparison.OrdinalIgnoreCase)) continue;
            var name = Path.GetFileName(previous);
            if (previous.Replace('\\', '/') != "images/rendered/" + name ||
                !Regex.IsMatch(name, "^" + image.Id + "(-[a-f0-9]{64})?\\.png$")) continue;
            try {
                var file = Program.Within(project.Folder, previous);
                if (File.Exists(file) && !IsLinked(file) && !IsLinked(Path.GetDirectoryName(file)!) &&
                    !IsLinked(Program.Within(project.Folder, "images"))) File.Delete(file);
            } catch (Exception error) { errors.Add(name + "：" + error.Message); }
        }
        return new { saved = project.Images.Count, cacheErrors = errors };
    }
    static bool IsLinked(string path) => (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0;
    public static ImageCacheCleanup CleanupCache(Project project)=>SweepRendered(project,project.Images.Select(image=>image.RenderedFile).Where(path=>path.Length>0),null);
    static ImageCacheCleanup CleanupDraft(Project project,ImageResource image,string path,string? savedRenderedFile){
        // The UI owns the unsaved draft baseline; background saves must not replace it.
        if(savedRenderedFile==null)return new(0,[]);
        var keep=new List<string>{path};if(savedRenderedFile.Length>0)keep.Add(savedRenderedFile);
        return SweepRendered(project,keep,image.Id);
    }
    static ImageCacheCleanup SweepRendered(Project project,IEnumerable<string> keep,string? imageId){
        int removed=0;var errors=new List<string>();
        try {
            if(!File.Exists(Program.Within(project.Folder,"unity-project.json")))throw new Exception("图片工程尚未保存");
            var images=Program.Within(project.Folder,"images");var folder=Program.Within(project.Folder,"images/rendered");
            if(!Directory.Exists(folder))return new(0,errors);
            if((File.GetAttributes(images)&FileAttributes.ReparsePoint)!=0||(File.GetAttributes(folder)&FileAttributes.ReparsePoint)!=0)throw new Exception("不清理目录联接或符号链接中的缓存");
            var retained=keep.Select(path=>Program.Within(project.Folder,path)).ToHashSet(StringComparer.OrdinalIgnoreCase);
            var files = imageId == null ? Directory.EnumerateFiles(folder, "*.png")
                : Directory.EnumerateFiles(folder, imageId + "-*.png").Append(Path.Combine(folder, imageId + ".png")).Where(File.Exists);
            foreach(var file in files){
                var name=Path.GetFileName(file);
                if(!Regex.IsMatch(name,"^[a-f0-9]{64}(-[a-f0-9]{64})?\\.png$")||retained.Contains(Path.GetFullPath(file)))continue;
                if(imageId!=null&&name!=imageId+".png"&&!name.StartsWith(imageId+"-",StringComparison.Ordinal))continue;
                try{if((File.GetAttributes(file)&FileAttributes.ReparsePoint)!=0)continue;File.Delete(file);removed++;}
                catch(Exception error){errors.Add(name+"："+error.Message);}
            }
        }catch(Exception error){errors.Add(error.Message);}
        return new(removed,errors);
    }
    public static ImageResource[] Ready(Project project, string[]? patchImageIds = null) {
        var scope = patchImageIds?.ToHashSet(StringComparer.Ordinal);
        var selected = project.Images.Where(i => i.Selected && (scope == null || scope.Contains(i.Id))).ToArray();
        if (!project.ImagesSkipped && selected.Any(i => !i.Completed && i.Error.Length == 0 && !i.Regions.Any(r => r.Error.Length > 0))) throw new Exception("请完成步骤 2.2 或明确跳过未完成的图片");
        var ready = selected.Where(i => i.Completed && i.Error.Length == 0 && i.RenderedFile.Length > 0 &&
            (i.RenderedKind == "imported" || !i.Regions.Any(r => r.Error.Length > 0))).ToArray();
        foreach (var image in ready) {
            if (Program.Hash(Program.Within(project.Folder, image.RenderedFile)) != image.RenderedHash) throw new Exception("译图缓存已变化，请重新生成译图：" + image.Name);
        }
        VerifyDependencies(project, ready);
        return ready;
    }

    internal static void VerifyDependencies(Project project, IEnumerable<ImageResource> images) {
        var dependencies = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var image in images) {
            if (image.DependencyFile.Length == 0) continue;
            if (!dependencies.TryGetValue(image.DependencyFile, out var hash))
                dependencies[image.DependencyFile] = hash = Program.Hash(Program.Within(project.Root, image.DependencyFile));
            if (hash != image.DependencyHash) throw new Exception("原图的 resS 数据已变化，请重新扫描：" + image.Name);
        }
    }
    public static void ApplyTexture(Project project, ImageResource image, AssetTypeValueField field) {
        var texture = TextureFile.ReadTextureFile(field);
        var rgba = TextureFile.EncodeManagedImage(Program.Within(project.Folder, image.RenderedFile), TextureFormat.RGBA32, out var width, out var height);
        if (width != texture.m_Width || height != texture.m_Height) throw new Exception("译图与游戏纹理尺寸不一致：" + image.Name);
        texture.m_TextureFormat = (int)TextureFormat.RGBA32; texture.m_MipCount = 1; texture.m_MipMap = false;
        texture.m_StreamingMipmaps = false; texture.m_StreamingMipmapsPriority = 0;
        texture.m_CompleteImageSize = rgba.Length;
        texture.m_StreamData = new TextureFile.StreamingInfo { path = "", offset = 0, size = 0 };
        texture.SetPictureData(rgba, width, height);
        texture.WriteTo(field);
    }
    public static void ApplyFile(Project project, ImageResource image, string destination) {
        var png = File.ReadAllBytes(Program.Within(project.Folder, image.RenderedFile));
        if (Path.GetExtension(image.File).Equals(".png", StringComparison.OrdinalIgnoreCase)) { File.WriteAllBytes(destination, png); return; }
        var decoded = ImageResult.FromMemory(png, StbImageSharp.ColorComponents.RedGreenBlueAlpha);
        using var output = File.Create(destination);
        new ImageWriter().WriteJpg(decoded.Data, decoded.Width, decoded.Height, StbImageWriteSharp.ColorComponents.RedGreenBlueAlpha, output, 95);
    }
    public static void VerifyTexture(Project project, ImageResource image, AssetTypeValueField field) {
        var texture = TextureFile.ReadTextureFile(field);
        var raw = texture.DecodeTextureRaw(texture.pictureData, false);
        var expected = ImageResult.FromMemory(File.ReadAllBytes(Program.Within(project.Folder, image.RenderedFile)), StbImageSharp.ColorComponents.RedGreenBlueAlpha);
        TextureOperations.FlipBGRA32Vertically(expected.Data, expected.Width, expected.Height);
        if (texture.m_Width != image.Width || texture.m_Height != image.Height || raw == null || !raw.SequenceEqual(expected.Data)) throw new Exception("译图重读像素校验失败：" + image.Name);
    }
    public static void Reset(Project project, string phase) {
        Directory.CreateDirectory(Path.GetDirectoryName(RecoveryMarker(project))!);
        Program.WriteJson(RecoveryMarker(project), new { manualReset = true });
        foreach (var image in project.Images) {
            if (image.Screening is JsonObject details) {
                details.Remove("redrawSelected");
                details.Remove("redrawError");
            }
            if (phase is "review" or "render") {
                if (image.RenderedFile.Length > 0) {
                    ClearRendered(image);
                    image.Completed = false;
                }
                if (phase == "review") {
                    var restored = false;
                    foreach (var region in image.Regions) {
                        if (region.BeforeReview is not { } first) continue;
                        (region.Translation, region.TranslationTarget, region.Error) = (first.Translation, first.TranslationTarget, first.Error);
                        region.BeforeReview = null;
                        restored = true;
                    }
                    if (restored) {
                        image.Completed = false;
                        var failures = image.Regions.Count(region => region.Selected && region.Error.Length > 0);
                        image.Error = failures == 0 ? "" : $"{failures} 个文字区域翻译失败，已保留初译结果";
                    }
                }
                continue;
            }
            ClearRendered(image);
            if (phase == "translate") {
                image.Completed = false; image.NoTranslationNeeded = false;
                if (image.OcrCompleted && image.SourceFile.Length > 0) image.Error = "";
                foreach (var region in image.Regions) {
                    region.Translation = ""; region.TranslationTarget = null;
                    region.BeforeReview = null; region.Error = "";
                }
                continue;
            }
            image.OcrCompleted = false; image.Completed = false; image.NoTranslationNeeded = false;
            if (image.SourceFile.Length > 0) image.Error = "";
            if (phase == "filter") {
                image.Screening = null;
                image.Selected = image.SourceFile.Length > 0;
                image.SelectionManual = null;
                image.Regions.Clear();
            } else if (phase == "refine") {
                RestoreInitialScreening(image);
            } else RestoreScreeningBeforeRecognition(image);
        }
        project.ImagesSkipped = false;
    }

    static void ClearRendered(ImageResource image) {
        image.RenderedFile = ""; image.RenderedHash = ""; image.RenderedKind = ""; image.RenderedTarget = null; image.RenderedInput = null;
    }

    static void RestoreInitialScreening(ImageResource image) {
        if (image.Screening is not JsonObject screening) { image.Regions.Clear(); return; }
        var wasRefined = screening["refineKey"] is not null;
        var state = screening["state"]?.GetValue<string>();
        var manual = screening["manualGroup"]?.GetValue<bool>() == true;
        if (!manual) {
            var initial = screening["initial"] ?? screening["beforeRefine"];
            if (initial is not null) {
                foreach (var key in new[] { "state", "reason", "boxes" }) screening[key] = initial[key]?.DeepClone();
            } else if (wasRefined) {
                screening["state"] = "review";
                screening["reason"] = "检测到疑似文字，待自动复筛";
            } else if (screening["reason"]?.GetValue<string>() is "正式识别完成" or "识别结果需复核" or "未识别出文字") {
                screening["state"] = "candidate";
                screening["reason"] = "检测到可信的文字";
            }
        }
        foreach (var key in new[] { "refineKey", "refineFailed", "beforeRefine", "beforeRecognition", "presence", "sourceSkip" }) screening.Remove(key);
        if (wasRefined) screening.Remove("reviewSelected");
        var restored = screening["state"]?.GetValue<string>();
        var initialRegions = screening["recognition"]?["lines"]?.Deserialize<List<ImageRegion>>(Program.Json);
        if (restored == "review" && (initialRegions?.Count ?? 0) == 0) {
            // Older runs retained the proposed regions unless the model promoted the image.
            if (state == "review" || wasRefined && state == "no-text")
                initialRegions = image.Regions.Where(region => region.OcrConfirmed != true).ToList();
            if ((initialRegions?.Count ?? 0) == 0) screening["reviewEvidenceMissing"] = true;
        }
        image.Regions = initialRegions ?? [];
        foreach (var region in image.Regions) {
            region.Translation = ""; region.TranslationTarget = null; region.Error = "";
            region.BeforeReview = null; region.OcrConfirmed = null;
        }
        if (!manual && image.SelectionManual != true) image.Selected = restored == "candidate";
        if (restored == "failed" && image.SourceFile.Length > 0) image.Error = screening["reason"]?.GetValue<string>() ?? image.Error;
    }

    static void RestoreScreeningBeforeRecognition(ImageResource image) {
        image.Regions.Clear();
        if (image.Screening is not JsonObject screening) return;
        var previous = screening["beforeRecognition"];
        if (previous != null) {
            screening["state"] = previous["state"]?.DeepClone();
            screening["reason"] = previous["reason"]?.DeepClone();
        } else if (screening["reason"]?.GetValue<string>() is "正式识别完成" or "识别结果需复核" or "未识别出文字") {
            screening["state"] = "candidate";
            screening["reason"] = "待正式识别";
        }
        screening.Remove("beforeRecognition");
        screening.Remove("reviewSelected");
        if (screening.Remove("sourceSkip") || previous != null || screening["reason"]?.GetValue<string>() == "待正式识别") {
            if (image.SelectionManual != true) image.Selected = screening["state"]?.GetValue<string>() == "candidate";
        }
    }
    public static void LoadStates(Project project, DateTime projectTime) {
        if (project.ImagesSkipped) {
            var resumed = ImageResumePath(project);
            if (File.Exists(resumed) && File.GetLastWriteTimeUtc(resumed) > projectTime) project.ImagesSkipped = false;
        }
        for (var index = 0; index < project.Images.Count; index++) {
            var image = project.Images[index];
            if (!Regex.IsMatch(image.Id, "^[a-f0-9]{64}$")) continue;
            var path = Program.Within(project.Folder, "images/state/" + image.Id + ".json");
            if (!File.Exists(path) || File.GetLastWriteTimeUtc(path) <= projectTime) continue;
            var saved = System.Text.Json.JsonSerializer.Deserialize<ImageResource>(File.ReadAllText(path), Program.Json) ?? throw new Exception("图片进度文件为空：" + image.Name);
            if (saved.Id != image.Id || saved.File != image.File || saved.Container != image.Container || saved.ObjectId != image.ObjectId || saved.SourceHash != image.SourceHash)
                throw new Exception("图片检查点与原图不一致，请重新扫描：" + image.Name);
            project.Images[index] = saved;
        }
    }
    public static void CommitStates(Project project) {
        var resumed = ImageResumePath(project);
        if (File.Exists(resumed)) File.Delete(resumed);
        foreach (var image in project.Images) if (Regex.IsMatch(image.Id, "^[a-f0-9]{64}$")) {
            var path = Program.Within(project.Folder, "images/state/" + image.Id + ".json"); if (File.Exists(path)) File.Delete(path);
        }
    }
    public static int Reuse(Project previous, Project scanned) {
        var prior = previous.Images.Where(i => i.SourceFile.Length > 0).ToDictionary(i => (i.File, i.Container, i.ObjectId, i.HidcFrame));
        var count = 0;
        var examined = 0; long lastReport = 0;
        foreach (var image in scanned.Images.Where(i => i.SourceFile.Length > 0)) {
            examined++;
            if (Environment.TickCount64 - lastReport >= 250) {
                lastReport = Environment.TickCount64;
                Program.Progress($"恢复图片结果：{examined} / {scanned.Images.Count} · {image.Name}", examined, scanned.Images.Count, scanned.Folder);
            }
            if (!prior.TryGetValue((image.File, image.Container, image.ObjectId, image.HidcFrame), out var saved)) continue;
            if (saved.SourceHash != image.SourceHash) {
                if (saved.Width != image.Width || saved.Height != image.Height) continue;
                var before = Program.Within(previous.Folder, saved.SourceFile);
                var after = Program.Within(scanned.Folder, image.SourceFile);
                if (!File.Exists(before) || !File.Exists(after) || Program.Hash(before) != saved.SourceHash || Program.Hash(after) != image.SourceHash) continue;
                var sameResource = image.Container.Length == 0 && saved.DependencyFile == image.DependencyFile && saved.DependencyHash == image.DependencyHash &&
                    previous.Hashes.TryGetValue(image.File, out var oldHash) && scanned.Hashes.TryGetValue(image.File, out var newHash) && oldHash == newHash;
                if (!sameResource) {
                    var original = ImageResult.FromMemory(File.ReadAllBytes(before), StbImageSharp.ColorComponents.RedGreenBlueAlpha);
                    var current = ImageResult.FromMemory(File.ReadAllBytes(after), StbImageSharp.ColorComponents.RedGreenBlueAlpha);
                    if (original.Width != current.Width || original.Height != current.Height || !original.Data.AsSpan().SequenceEqual(current.Data)) continue;
                }
            }
            image.Selected = saved.Selected; image.OcrCompleted = saved.OcrCompleted; image.Completed = saved.Completed; image.Error = saved.Error;
            image.SelectionManual = saved.SelectionManual; image.Screening = saved.Screening?.DeepClone();
            image.RenderedTarget = saved.RenderedTarget; image.NoTranslationNeeded = saved.NoTranslationNeeded;
            image.Regions = saved.Regions;
            if (saved.RenderedFile.Length > 0) {
                var source = Program.Within(previous.Folder, saved.RenderedFile);
                if (File.Exists(source) && Program.Hash(source) == saved.RenderedHash) {
                    image.RenderedFile = "images/rendered/" + image.Id + ".png";
                    var target = Program.Within(scanned.Folder, image.RenderedFile); Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                    File.Copy(source, target, true); image.RenderedHash = saved.RenderedHash;image.RenderedKind=saved.RenderedKind;
                    image.RenderedInput = saved.RenderedInput;
                } else {
                    image.Completed = false;
                    image.Error = "旧译图缺失或校验失败，已保留识别和翻译结果，可重新生成译图";
                }
            }
            if (image.OcrCompleted || image.Regions.Count > 0 || image.Completed) count++;
        }
        return count;
    }
    static string RecoveryMarker(Project project) => Path.Combine(project.Folder, "images", "previous-results-checked.json");
    public static int RestorePreviousResults(Project project, string projectsRoot)
    {
        if (project.Images.Count == 0 || File.Exists(RecoveryMarker(project))) return 0;
        var count = 0;
        foreach (var folder in Directory.EnumerateDirectories(projectsRoot, "unity-project-*").OrderByDescending(Directory.GetLastWriteTimeUtc)) {
            if (WorkflowReset.IsRetiredProject(folder) || Path.GetFullPath(folder).Equals(Path.GetFullPath(project.Folder), StringComparison.OrdinalIgnoreCase)) continue;
            var candidates = project.Images.Where(image => !image.OcrCompleted && image.Regions.Count == 0 && image.RenderedFile.Length == 0 && image.Error.Length == 0).ToList();
            if (candidates.Count == 0) break;
            var path = Path.Combine(folder, "unity-project.json"); if (!File.Exists(path)) continue;
            Program.Progress("正在匹配旧工程的图片识别、译文和勾选状态", count, project.Images.Count, project.Folder);
            var previous = Program.Load(path);
            if (!Path.GetFullPath(previous.Root).Equals(Path.GetFullPath(project.Root), StringComparison.OrdinalIgnoreCase)) continue;
            previous.Images = previous.Images.Where(image => image.OcrCompleted || image.Regions.Count > 0 || image.RenderedFile.Length > 0).ToList();
            count += Reuse(previous, new Project { Root = project.Root, Folder = project.Folder, Images = candidates, Hashes = project.Hashes });
        }
        if (count > 0) {
            project.Warnings.Add($"已从旧工程恢复 {count} 张图片的识别、译文和勾选状态。");
            Program.Save(project);
        }
        Directory.CreateDirectory(Path.GetDirectoryName(RecoveryMarker(project))!);
        Program.WriteJson(RecoveryMarker(project), new { restored = count });
        return count;
    }
}
