{
  pkgs,
  pnpm,
  t3codeElectron,
}:
let
  inherit (pkgs) lib;
  packages = [
    pkgs.git
    t3codeElectron
    pkgs.nodejs_26
    pkgs.libsecret
    pkgs.openssl
    pkgs.pkg-config
    pnpm
    pkgs.python3
    pkgs.xdg-utils
  ];
  env = {
    ELECTRON_SKIP_BINARY_DOWNLOAD = "1";
    T3CODE_DESKTOP_ELECTRON_PATH = lib.getExe t3codeElectron;
    npm_config_nodedir = "${pkgs.electron_44.headers}";
    OPENSSL_DIR = "${pkgs.openssl.dev}";
    OPENSSL_INCLUDE_DIR = "${pkgs.openssl.dev}/include";
    OPENSSL_LIB_DIR = "${pkgs.openssl.out}/lib";
    SSL_CERT_FILE = "${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt";
  };
  # Collects the exact PKG_CONFIG_PATH that nixpkgs' pkg-config setup hook
  # computes for libsecret and openssl, without invoking `nix develop` at launch.
  pkgConfigEnv =
    pkgs.runCommand "t3code-local-pkg-config-env.sh"
      {
        nativeBuildInputs = [ pkgs.pkg-config ];
        buildInputs = [
          pkgs.libsecret
          pkgs.openssl
        ];
      }
      ''
        {
          printf 'export PKG_CONFIG_PATH=%q"''${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"\n' "''${PKG_CONFIG_PATH:-}"
        } > "$out"
      '';
  runtimePath = lib.makeBinPath (
    packages
    ++ [
      pkgs.bashInteractive
      pkgs.coreutils
      pkgs.diffutils
      pkgs.findutils
      pkgs.gawk
      pkgs.gnugrep
      pkgs.gnumake
      pkgs.gnused
      pkgs.stdenv.cc
      pkgs.util-linux
    ]
  );
in
{
  inherit
    packages
    env
    pkgConfigEnv
    runtimePath
    ;
}
