"""Reviewed synthetic Mabel assets shared by Git checks, packaging and voice setup."""
import hashlib
from pathlib import Path
import shutil

# Fixed relative names, byte counts and digests. Private profiles, new recordings,
# unrelated images, downloaded models and native binaries never qualify here.
FILES = {
    'easy.pcm': (76032, 'bf52a40544476dc37639acd1b4678f6bd7c987bad6ae33c1732cf2f11360f4e2'),
    'fair-dry.pcm': (63292, '9b053014106d6dc7171f475964a4cb8d74bec032b9926b5bb7f72734fcab4dd7'),
    'fine-dry.pcm': (131594, 'fc15b756985443a5ca6481a244faa2ca83bd30ad9575b1a76dd5fd28e2d2c8b0'),
    'for-ya.pcm': (31776, 'e38a5f0cbeda799f1ec353fc62849df8bbf2ee5aa5789a9ef8ccbbdf10ef9b8e'),
    'listen.pcm': (50982, '9568c7f8950e4588924145266bdd8ab51be91d844adbba9b918af648b63cc6f3'),
    'look.pcm': (51184, '47e2924bee5a49c30ae6b4609f683e997f3a3d9e07866c6126eaf0d090dd04c0'),
    'now.pcm': (45666, 'd28d5c3a603b619050d3453f3a3697621677c8c9c2165abe4652ec9b5f0043f1'),
    'reckon-dry.pcm': (51874, '73bb23197d446675a87d41cba1ffead7b718bab3c52fd99e3db5ea93c7678261'),
    'reckon.pcm': (54936, '6d60c2afb416fb8b6c8282c5441da505b21c61e3876f7be58148cbd216dfafed'),
    'reference.txt': (140, '979e9fb7998d2f654b66a3cc15d417490a31240c84c308bced7e3085a1c0edb5'),
    'reference.wav': (461262, '1b3a486b54cd8cfcde59607c9a66e0249429af04489450ea4d0fe65e6663c2b1'),
    'scene/galaxy.png': (1946883, '92d6135a8fac81f46f80798da3f8982429764a59e8afcbfb80c8a903a367f855'),
    'scene/gold-0.webp': (393036, '7d07521aae362277b03600837a8dad6fd3cf3bc6410f690a98dd6218aeb27447'),
    'scene/gold-1.webp': (393704, '6ba7ab738e1f783a5b0f717c0deb60844fcb12e85c6a31c990b9ca876acd8b92'),
    'scene/gold-2.webp': (390462, '29578ab5416116f04c4fe386b5d4645df912c54701b5910b8823c00935c27fbb'),
    'scene/gold-3.webp': (337180, '373c0ee454e84f34c590ad21960eaeb46f4f038e7793b7cb62eada8b591d6f9f'),
    'scene/look-up.png': (2091823, 'b47b3bb896974e77064442267fad7671649805777ad21ab67d3940befe54acd4'),
    'second.pcm': (44206, 'be90223dfcde69a3779943e0e1a6cf98cbf7f5d630a640091aaecc9c1929d77a'),
    'there.pcm': (56558, '68cb761152860be9ec7550dc450f854902ddb5db122aee5ce0056be8bd37906a'),
    'voice.json': (1097, '24d4f94fc201ab2cee6fddedff0281b3aeef4d368121492f0dacfc1ae20c0ffb'),
    'voice.safetensors': (256136, '81ee683f2887cfe97b42af28d5e432e2a530207de38257b56df65c8cf26600f5'),
    'welcome-chaos.pcm': (231278, '345fad2195824912e709ca74f1f3e0bc5a12fd5070dc48faa1ce3c645eff2be7'),
    'welcome-memory.pcm': (123296, 'b164a178a03a1de90b425525b7bbb3f4c43a2baba9f79aa44a3b163bdd468d6f'),
    'welcome-plan.pcm': (176562, '569ab0273eba3d068774245909bb9d5106d2b99e3f4e83c9e68e7b833b85ba1a'),
    'welcome-quick.pcm': (112914, '63fb0228e632c895e6fc9d86cad20eedcd98c8988b291c1013686ac110899b45'),
    'welcome-tabs.pcm': (180556, 'ef56d155e2b91b51a29506be7b33da8226d1e2238cd6e8d55d917f0edeac1b27'),
    'well-dry.pcm': (60228, '974ac423b6592e5f38f97b2c610cec96d5bc6404bbf1dd27a696ded104c050b3'),
}


def verify_member(name, data):
    if name not in FILES or FILES[name] != (len(data), hashlib.sha256(data).hexdigest()):
        raise ValueError('Unapproved or modified Mabel file: ' + name)


def check_pack(root):
    root = Path(root)
    if root.is_symlink() or not root.is_dir():
        raise ValueError('Missing Mabel assets')
    found = set()
    for path in root.rglob('*'):
        name = path.relative_to(root).as_posix()
        if path.is_symlink():
            raise ValueError('Link in Mabel assets')
        if path.is_dir() and name == 'scene':
            continue
        if name not in FILES or not path.is_file() or path.stat().st_size != FILES[name][0]:
            raise ValueError('Unexpected Mabel asset: ' + name)
        verify_member(name, path.read_bytes())
        found.add(name)
    if found != set(FILES):
        raise ValueError('Incomplete Mabel asset set')


def stage_pack(source, dest):
    check_pack(source)
    dest.mkdir(mode=0o700, parents=True)
    (dest/'scene').mkdir(mode=0o700)
    for name in FILES:
        shutil.copyfile(source/name, dest/name)
    check_pack(dest)
