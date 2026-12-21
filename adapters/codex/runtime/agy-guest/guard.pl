use strict;
use warnings;
use POSIX ();
# Landlock v6+ on Linux. Isolate abstract UNIX sockets and signals as
# well as filesystem access. The auth seed is readable, never writable.
my $lane = shift;
die unless $lane =~ /\A[a-f0-9]{32}\z/;
my $root="/home/tester/jobs/$lane";
my $copy = @ARGV == 1 && $ARGV[0] =~ /\A--((?:seed-work|collect-work)(?:-medium-v1)?|check-work)\z/ ? $1 : undef;
delete $ENV{DBUS_SESSION_BUS_ADDRESS};
$ENV{HOME}=$root;
$ENV{TMPDIR}="$root/tmp";
$ENV{XDG_RUNTIME_DIR}="$root/tmp";
$ENV{XDG_CONFIG_HOME}="$root/.config";
$ENV{XDG_DATA_HOME}="$root/.local/share";
umask 0077;
chdir ($copy ? $root : "$root/work") or die $!;
die "ABI" unless syscall(444,0,0,1)>=6;
my $fs=(1<<16)-1;
my $attr=pack("Q<Q<Q<",$fs,0,3);
my $fd=syscall(444,$attr,length($attr),0);
die "create $!" if $fd<0;
sub allow {
 my ($path,$rights)=@_;
 sysopen(my $f,$path,0x200000) or die "open $path $!";
 my $rule=pack("Q<l<",$rights,fileno($f));
 syscall(445,$fd,1,$rule,0)==0 or die "rule $path $!";
}
# Read libraries and data, but only execute the trusted startup chain.
allow("/usr",12);
allow("/usr/bin/python3",1);
allow((POSIX::uname())[4] eq "x86_64" ? "/lib64/ld-linux-x86-64.so.2" : "/lib/ld-linux-aarch64.so.1",1);
allow("/opt/pstack/exec-once.py",4);
allow("/etc",12);
allow("/proc/self",12);
allow("/proc/sys/kernel/osrelease",4);
allow("/dev/null",6);
allow("/dev/urandom",4);
allow("/dev/random",4);
allow($root,$fs & ~1);
if ($copy) {
 allow("/opt/pstack/work-copy.py",4);
 allow("/opt/pstack/pstack-terminal.md",4);
 allow("/opt/pstack/pstack-worker.md",4);
} else {
 allow("/usr/local/bin/agy",1);
 allow("/home/tester/seed/auth",4);
}

syscall(446,$fd,0)==0 or die "restrict $!";
exec "/usr/bin/python3", "-IS", "/opt/pstack/exec-once.py",
     ($copy ? ("copy", $copy) : ("agy", @ARGV)) or die "exec $!";
