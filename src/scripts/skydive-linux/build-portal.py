"""Build the private GNOME 46.2 backend from verified public inputs. No system install."""
import argparse
from hashlib import sha256
from pathlib import Path
from shutil import copyfile
import subprocess
from tempfile import TemporaryDirectory


def checked(path, digest):
    if sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Unexpected bytes in {path.name}")
    return path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    parser.add_argument("--fetch", action="store_true", help="fetch missing public sources only")
    parser.add_argument("--guest", action="store_true", help="use GTK 4.18-compatible Wayland initialization")
    args = parser.parse_args()
    cache = args.cache.resolve()
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    inputs = []
    for line in Path(__file__).with_name("portal-sources.sha256").read_text().splitlines():
        digest, url = line.split()
        file = cache / url.split("/")[-1]
        if not file.exists() and args.fetch:
            with TemporaryDirectory(dir=cache) as tmp:
                download = Path(tmp) / file.name
                subprocess.run(["/usr/bin/curl", "-q", "-fsSL", "--proto", "=https",
                                "--max-time", "60", url, "-o", download], check=True)
                checked(download, digest).rename(file)
        inputs.append(checked(file, digest))
    if args.fetch:
        print("Public inputs verified", len(inputs))
        return

    # Compile without network access in the normal workspace sandbox. Debian
    # packages supply headers and linker symlinks only. No maintainer scripts.
    archive, cleanup, signals, *packages = inputs
    with TemporaryDirectory(dir=cache, prefix="build-") as tmp:
        root = Path(tmp)
        prefix = root / "headers/usr"
        lib = prefix / "lib/x86_64-linux-gnu"
        env = {"HOME": tmp, "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", "CC": "/usr/bin/cc",
               "CCACHE_DISABLE": "1", "SOURCE_DATE_EPOCH": "1720000000",
               "CFLAGS": f"-ffile-prefix-map={tmp}=. -O2 -Werror=format-security -Wformat "
                         "-fstack-protector-strong -D_FORTIFY_SOURCE=3",
               "LDFLAGS": "-Wl,-z,relro,-z,now",
               "PKG_CONFIG_PATH": f"{lib}/pkgconfig:{prefix}/share/pkgconfig"}

        def run(*command, cwd=root):
            subprocess.run(command, env=env, cwd=cwd, check=True)

        for pkg in packages:
            run("dpkg-deb", "-x", pkg, "headers")
        # Use the matching system runtime SONAMEs. No cache path or private
        # shared library may be searched by the executable at runtime.
        links = {}
        for link in lib.glob("*.so"):
            soname = link.readlink().name
            if not (Path("/usr/lib/x86_64-linux-gnu") / soname).is_file():
                raise ValueError(f"Missing installed runtime {soname}")
            links["-l" + link.name[3:-3]] = "-l:" + soname
        for pc in prefix.rglob("*.pc"):
            lines = []
            for line in pc.read_text().splitlines():
                if line.startswith("Libs:"):
                    line = " ".join(links.get(word, word) for word in line.split() if not word.startswith("-L"))
                lines.append(line.replace("/usr", str(prefix)))
            pc.write_text("\n".join(lines) + "\n")
        run("tar", "-xJf", archive)
        src = root / "xdg-desktop-portal-gnome-46.2"
        for patch in (cleanup, signals):
            run("patch", "--batch", "--fuzz=0", "-p1", "-i", patch, cwd=src)
        checked(src / "src/screencast.c", "f8e5c41750de9814b9ab18170892ae2649f830b0e21dd772b456d76febbfa764")
        if args.guest:
            # GTK 4.18 traps gdk_display_open before gtk_init. Let GTK open
            # the very same Mutter-supplied WAYLAND_SOCKET and use its default
            # display. Keep the portal-only service channel and Wayland backend.
            wayland = src / "src/externalwindow-wayland.c"
            code = wayland.read_text()
            before = '  gdk_set_allowed_backends ("wayland");\n  display = gdk_display_open (NULL);\n  g_assert (display);'
            if code.count(before) != 1 or code.index('g_setenv ("WAYLAND_SOCKET"') > code.index(before):
                raise ValueError("Unexpected Wayland startup sequence")
            wayland.write_text(code.replace(before, '''  gdk_set_allowed_backends ("wayland");
  if (!gtk_init_check ())
    {
      g_set_error_literal (error, G_IO_ERROR, G_IO_ERROR_FAILED,
                           "Failed to initialize the portal display");
      return NULL;
    }
  display = gdk_display_get_default ();'''))
        run("meson", "setup", "--prefix=/usr", "--wrap-mode=nodownload",
            "--buildtype=release", "build", src.name)
        run("ninja", "-j3", "-C", "build", "src/xdg-desktop-portal-gnome")
        binary = root / "build/src/xdg-desktop-portal-gnome"
        run("strip", binary)
        dynamic = subprocess.check_output(["readelf", "-d", binary], env=env)
        if b"(RPATH)" in dynamic or b"(RUNPATH)" in dynamic:
            raise ValueError("Unexpected runtime library search path")
        digest = sha256(binary.read_bytes()).hexdigest()
        destination = cache / ("portal-" + digest)
        if not destination.exists():
            copyfile(binary, destination)
            destination.chmod(0o700)
        checked(destination, digest)
        print("Verified GNOME portal 46.2 with two pinned upstream fixes", destination)


if __name__ == "__main__":
    main()
