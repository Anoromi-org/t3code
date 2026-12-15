{
  description = "T3 Code desktop app and development environment";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forAllSystems = nixpkgs.lib.genAttrs systems;
      mkPkgs = system: import nixpkgs { inherit system; };
      mkPnpm = pkgs: pkgs.callPackage ./nix/pnpm.nix { };
      mkElectron = pkgs: pkgs.callPackage ./nix/electron.nix { };
      mkRustHelper = pkgs: name: pkgs.callPackage ./nix/rust-helper.nix { inherit name; };
      mkSource =
        pkgs:
        import ./nix/source.nix {
          lib = pkgs.lib;
          src = ./.;
        };
      mkDesktop =
        system:
        let
          pkgs = mkPkgs system;
          pnpm = mkPnpm pkgs;
          t3codeElectron = mkElectron pkgs;
        in
        pkgs.callPackage ./nix/desktop.nix {
          inherit pnpm t3codeElectron;
          hyprlandSnapShot = mkRustHelper pkgs "hyprland-snap-shot";
          kdeSnapShot = mkRustHelper pkgs "kde-snap-shot";
          resourceMonitor = mkRustHelper pkgs "resource-monitor";
          src = mkSource pkgs;
        };
    in
    {
      packages = forAllSystems (system: rec {
        desktop = mkDesktop system;
        default = desktop;
        pnpm = mkPnpm (mkPkgs system);
        pnpm-deps = desktop.pnpmDeps;
      });

      devShells = forAllSystems (
        system:
        let
          pkgs = mkPkgs system;
          pnpm = mkPnpm pkgs;
          t3codeElectron = mkElectron pkgs;
          devEnv = import ./nix/dev-env.nix {
            inherit pkgs pnpm t3codeElectron;
          };
        in
        {
          default = pkgs.mkShell {
            inherit (devEnv) packages env;
          };
        }
      );

      checks = forAllSystems (system: {
        desktop = self.packages.${system}.desktop;
        home-manager-local = import ./nix/tests/home-manager-local.nix {
          inherit self;
          pkgs = mkPkgs system;
        };
      });

      formatter = forAllSystems (system: (mkPkgs system).nixfmt);
      homeManagerModules.default = import ./nix/home-manager.nix { inherit self; };
    };
}
